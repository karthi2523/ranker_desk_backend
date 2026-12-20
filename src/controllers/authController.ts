import { listOptions } from '../utils/list';
import { handleKnownError } from '../middleware/errors';
import { Request, Response } from 'express';
import bcrypt from 'bcryptjs';

import prisma from '../utils/prisma';
import { issueAccessToken, sessionHash, otpDigest, generateDeviceFingerprint } from '../utils/jwt';
import { clearAuthCookie, setAuthCookie } from '../utils/authCookie';
import { AuthRequest } from '../middleware/auth';
import { sendOtpEmail, isEmailConfigured } from '../utils/email';
import { notifyAccount } from '../services/notifications';
import { randomInt } from 'crypto';

export const register = async (req: Request, res: Response) => {
    try {
        const { email, password, name, phone } = req.body;

        if (!isEmailConfigured()) {
            return res.status(503).json({ message: 'Email verification is unavailable' });
        }
        const existingUser = await prisma.user.findUnique({ where: { email } });
        if (existingUser) {
            return res.status(400).json({ message: 'User already exists' });
        }

        const passwordHash = await bcrypt.hash(password, 10);
        const user = await prisma.user.create({
            data: { email, passwordHash, name, phone },
        });

        // Generate OTP: Cryptographically secure
        await sendChallenge(email, 'verify');

        // Create Notification
        await notifyAccount(user.id, 'Verification Code Sent', 'Your email verification code has been sent to your inbox.', 'INFO');

        res.status(201).json({ message: 'User registered successfully. Please verify your email.', userId: user.id });
    } catch (error) {
        if (handleKnownError(error, res)) return;
        res.status(500).json({ message: 'Server error' });
    }
};

export const verifyOtp = async (req: Request, res: Response) => {
    try {
        const { email, code } = req.body;

        const otpRecord = await prisma.otp.findFirst({
            where: { email, code: { startsWith: 'verify:' } },
            orderBy: { createdAt: 'desc' },
        });

        if (!otpRecord || otpRecord.expiresAt <= new Date() || otpRecord.code !== otpDigest(email, 'verify', code)) {
            return res.status(400).json({ message: 'Invalid or expired OTP' });
        }

        const user = await prisma.user.findUnique({ where: { email } });
        if (!user || user.isVerified || user.role !== 'USER') {
            return res.status(400).json({ message: 'Invalid or expired OTP' });
        }
        return await startSession(req, res, user, otpRecord);
    } catch (error) {
        if (handleKnownError(error, res)) return;
        res.status(500).json({ message: 'Server error' });
    }
};

export const resendOtp = async (req: Request, res: Response) => {
    try {
        const { email } = req.body;

        const user = await prisma.user.findUnique({ where: { email } });
        if (!user) {
            return res.status(404).json({ message: 'User not found' });
        }

        const purpose = user.role === 'ADMIN' ? 'admin' : 'verify';
        if ((user.isVerified || purpose === 'admin') && (user.role !== 'ADMIN' || !await prisma.otp.findFirst({
            where: { email, code: { startsWith: 'admin:' }, expiresAt: { gt: new Date() } }
        }))) return res.status(403).json({ message: 'Sign in again to request a code' });

        // Generate new OTP: Cryptographically secure
        await sendChallenge(email, purpose);

        // Create Notification
        await notifyAccount(user.id, 'New OTP Sent', 'A new verification code has been sent to your email.', 'INFO');

        res.json({ message: 'New OTP sent to your email' });
    } catch (error) {
        if (handleKnownError(error, res)) return;
        res.status(500).json({ message: 'Server error' });
    }
};

export const login = async (req: Request, res: Response) => {
    try {
        const { email, password } = req.body;

        const user = await prisma.user.findUnique({ where: { email } });
        if (!user) {
            return res.status(401).json({ message: 'Invalid credentials' });
        }

        const isMatch = await bcrypt.compare(password, user.passwordHash);
        if (!isMatch) {
            return res.status(401).json({ message: 'Invalid credentials' });
        }

        if (!user.isVerified && user.role !== 'ADMIN') {
            // Generate and send OTP automatically on login attempt
            await sendChallenge(email, 'verify');

            return res.status(403).json({
                message: 'Account unverified. A new code has been sent to your email.',
                unverified: true
            });
        }

        // ADMIN 2FA: Enforce OTP for all Admin logins
        if (user.role === 'ADMIN') {
            await sendChallenge(email, 'admin');

            return res.json({
                message: 'Two-factor authentication required. Check your email.',
                require2FA: true
            });
        }

        // SINGLE SESSION ENFORCEMENT: Prevent login if active session exists on another device
        return await startSession(req, res, user);
    } catch (error) {
        if (handleKnownError(error, res)) return;
        res.status(500).json({ message: 'Server error' });
    }
};

export const verifyLogin2fa = async (req: Request, res: Response) => {
    try {
        const { email, code } = req.body;

        const user = await prisma.user.findUnique({ where: { email } });
        if (!user) return res.status(404).json({ message: 'User not found' });

        if (user.role !== 'ADMIN') return res.status(403).json({ message: 'Invalid challenge' });
        const otpRecord = await prisma.otp.findFirst({
            where: { email, code: { startsWith: 'admin:' } },
            orderBy: { createdAt: 'desc' },
        });

        if (!otpRecord || otpRecord.expiresAt <= new Date() || otpRecord.code !== otpDigest(email, 'admin', code)) {
            return res.status(400).json({ message: 'Invalid or expired OTP' });
        }

        return await startSession(req, res, user, otpRecord);
    } catch (error) {
        if (handleKnownError(error, res)) return;
        res.status(500).json({ message: 'Server error' });
    }
};

export const logout = async (req: AuthRequest, res: Response) => {
    try {
        const userId = req.user?.userId;
        const exceptCurrent = req.body?.exceptCurrent === true;
        if (userId) {
            await prisma.session.updateMany({
                where: { userId, isActive: true,
                    ...(exceptCurrent ? { tokenHash: { not: sessionHash(req.user!.sid) } } : {})
                },
                data: { isActive: false },
            });
        }
        if (!exceptCurrent) clearAuthCookie(req, res);
        res.json({ message: 'Logged out successfully' });
    } catch (error) {
        if (handleKnownError(error, res)) return;
        res.status(500).json({ message: 'Server error' });
    }
};

export const getMe = async (req: AuthRequest, res: Response) => {
    try {
        const userId = req.user?.userId;
        const user = await prisma.user.findUnique({
            where: { id: userId },
            select: { id: true, email: true, name: true, phone: true, role: true }
        });
        res.json(user);
    } catch (error) {
        if (handleKnownError(error, res)) return;
        res.status(500).json({ message: 'Server error' });
    }
};

export const updateProfile = async (req: AuthRequest, res: Response) => {
    try {
        const userId = req.user?.userId;
        const { name, phone } = req.body;

        if (!name) {
            return res.status(400).json({ message: 'Name is required' });
        }

        const updatedUser = await prisma.user.update({
            where: { id: userId },
            data: { name, phone },
            select: { id: true, email: true, name: true, phone: true, role: true }
        });

        res.json({ message: 'Profile updated successfully', user: updatedUser });
    } catch (error) {
        if (handleKnownError(error, res)) return;
        res.status(500).json({ message: 'Server error' });
    }
};

export const getSessions = async (req: AuthRequest, res: Response) => {
    try {
        const userId = req.user?.userId;
        const sessions = await prisma.session.findMany({
            where: { userId, isActive: true, expiresAt: { gt: new Date() } },
            orderBy: { lastActiveAt: 'desc' }
        });
        res.json(sessions.map(({ tokenHash, ...session }) => session));
    } catch (error) {
        if (handleKnownError(error, res)) return;
        res.status(500).json({ message: 'Server error' });
    }
};

export const revokeSession = async (req: AuthRequest, res: Response) => {
    try {
        const id = req.params.id as string;
        const userId = req.user?.userId;

        const session = await prisma.session.findUnique({
            where: { id }
        });

        if (!session || session.userId !== userId) {
            return res.status(404).json({ message: 'Session not found or not owned by user' });
        }

        await prisma.session.update({
            where: { id },
            data: { isActive: false }
        });

        res.json({ message: 'Session revoked successfully' });
    } catch (error) {
        if (handleKnownError(error, res)) return;
        res.status(500).json({ message: 'Server error' });
    }
};

export const listUsers = async (req: AuthRequest, res: Response) => {
    try {
        const users = await prisma.user.findMany({
            ...listOptions(req),
            select: { id: true, email: true, name: true, role: true, createdAt: true },
        });
        res.json(users);
    } catch (error) {
        if (handleKnownError(error, res)) return;
        res.status(500).json({ message: 'Server error' });
    }
};

export const requestPasswordChange = async (req: AuthRequest, res: Response) => {
    try {
        const userId = req.user?.userId;
        const { currentPassword } = req.body;

        const user = await prisma.user.findUnique({ where: { id: userId } });
        if (!user) {
            return res.status(404).json({ message: 'User not found' });
        }

        const isMatch = await bcrypt.compare(currentPassword, user.passwordHash);
        if (!isMatch) {
            return res.status(401).json({ message: 'Current password is incorrect' });
        }

        await sendChallenge(user.email, 'password');

        await notifyAccount(user.id, 'Password Change OTP', 'A verification code for your password change has been sent to your email.', 'WARNING');

        res.json({ message: 'Verification code sent to your email' });
    } catch (error) {
        if (handleKnownError(error, res)) return;
        res.status(500).json({ message: 'Server error' });
    }
};

export const completePasswordChange = async (req: AuthRequest, res: Response) => {
    try {
        const userId = req.user?.userId;
        const { code, newPassword } = req.body;

        const user = await prisma.user.findUnique({ where: { id: userId } });
        if (!user) {
            return res.status(404).json({ message: 'User not found' });
        }

        const otpRecord = await prisma.otp.findFirst({
            where: { email: user.email, code: { startsWith: 'password:' } },
            orderBy: { createdAt: 'desc' },
        });

        if (!otpRecord || otpRecord.expiresAt <= new Date() || otpRecord.code !== otpDigest(user.email, 'password', code)) {
            return res.status(400).json({ message: 'Invalid or expired OTP' });
        }

        const passwordHash = await bcrypt.hash(newPassword, 10);
        const changed = await prisma.$transaction(async tx => {
            await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${userId} FOR UPDATE`;
            const consumed = await tx.otp.deleteMany({ where: {
                id: otpRecord.id, email: user.email, expiresAt: { gt: new Date() }
            } });
            if (!consumed.count) return false;
            await tx.user.update({ where: { id: userId, passwordHash: user.passwordHash }, data: { passwordHash } });
            await tx.session.updateMany({ where: { userId }, data: { isActive: false } });
            return true;
        });
        if (!changed) return res.status(400).json({ message: 'Invalid or expired OTP' });
        clearAuthCookie(req, res);

        res.json({ message: 'Password updated successfully' });
    } catch (error) {
        if (handleKnownError(error, res)) return;
        res.status(500).json({ message: 'Server error' });
    }
};

export const deleteUser = async (req: AuthRequest, res: Response) => {
    try {
        const { id } = req.params as { id: string };

        // Prevent self-deletion
        if (id === (req.user?.userId as string)) {
            return res.status(400).json({ message: 'Administrative override: self-termination blocked.' });
        }

        const user = await prisma.user.findUnique({ where: { id } });
        if (!user) {
            return res.status(404).json({ message: 'Entity not found in registry.' });
        }

        await prisma.$transaction([
            prisma.otp.deleteMany({ where: { email: user.email } }),
            prisma.user.delete({ where: { id } })
        ]);

        res.json({ message: 'Entity purged from registry successfully.' });
    } catch (error) {
        if (handleKnownError(error, res)) return;
        res.status(500).json({ message: 'Server error during purge operation.' });
    }
};

export const updateUserRole = async (req: AuthRequest, res: Response) => {
    try {
        const { id } = req.params as { id: string };
        const { role } = req.body as { role: 'USER' | 'ADMIN' };

        if (!['USER','ADMIN'].includes(role)) return res.status(400).json({ message: 'Invalid role' });
        // Prevent self-role-change to avoid locking self out of admin
        if (id === (req.user?.userId as string)) {
            return res.status(400).json({ message: 'Administrative override locked: self-demotion prevented.' });
        }

        const user = await prisma.user.update({
            where: { id },
            select: { id: true, name: true, email: true, role: true },
            data: { role, sessions: { updateMany: { where: { isActive: true }, data: { isActive: false } } } }
        });

        res.json({ message: `Personnel role updated to ${role} successfully.`, user });
    } catch (error) {
        if (handleKnownError(error, res)) return;
        res.status(500).json({ message: 'Failed to update personnel status.' });
    }
};

async function startSession(req: Request, res: Response, user: import('@prisma/client').User, challenge?: { id: string }) {
    const deviceFingerprint = req.body.deviceFingerprint || generateDeviceFingerprint();
    const { accessToken, tokenHash } = issueAccessToken(user);
    const accepted = await prisma.$transaction(async tx => {
        const userId = user.id;
        await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${userId} FOR UPDATE`;
        const current = await tx.user.findUnique({ where: { id: userId } });
        if (!current || current.role !== user.role || current.passwordHash !== user.passwordHash) return 'expired';
        if (current.isVerified !== user.isVerified || (!challenge && (!current.isVerified || current.role === 'ADMIN'))) {
            return 'expired';
        }
        const other = await tx.session.findFirst({
            where: { userId, isActive: true, expiresAt: { gt: new Date() }, deviceFingerprint: { not: deviceFingerprint } }
        });
        if (other && !req.body.forceLogin) return 'busy';
        if (challenge) {
            const consumed = await tx.otp.deleteMany({ where: { id: challenge.id, expiresAt: { gt: new Date() } } });
            if (!consumed.count) return 'expired';
            const prefix = current.role === 'ADMIN' ? 'admin:' : 'verify:';
            await tx.otp.deleteMany({ where: { email: user.email, code: { startsWith: prefix } } });
            if (!current.isVerified) {
                await tx.user.update({ where: { id: userId }, data: { isVerified: true } });
            }
        }
        await tx.session.updateMany({ where: { userId, isActive: true }, data: { isActive: false } });
        const previous = await tx.session.findFirst({ where: { userId, deviceFingerprint } });
        const data = { tokenHash, isActive: true, lastActiveAt: new Date(), expiresAt: new Date(Date.now() + 900000) };
        if (previous) await tx.session.update({ where: { id: previous.id }, data });
        else await tx.session.create({ data: { userId, deviceFingerprint, ...data } });
        return 'ok';
    });
    if (accepted === 'busy') return res.status(403).json({ activeSessionExists: true, message: 'Account is already logged in on another device.' });
    if (accepted !== 'ok') return res.status(401).json({ message: 'Please sign in again' });
    setAuthCookie(req, res, accessToken);
    const { id, name, email, phone, role } = user;
    return res.json({ message: 'Login successful', accessToken, user: { id, name, email, phone, role } });
}

async function sendChallenge(email: string, purpose: 'verify' | 'admin' | 'password') {
    const code = randomInt(100000, 1000000).toString();
    const expiresAt = new Date(Date.now() + 600000);
    const record = await prisma.$transaction(async tx => {
        await tx.$queryRaw`SELECT id FROM "User" WHERE email = ${email} FOR UPDATE`;
        await tx.otp.deleteMany({ where: { email, code: { startsWith: purpose + ':' } } });
        return tx.otp.create({ data: { email, code: otpDigest(email, purpose, code), expiresAt } });
    });
    try {
        await sendOtpEmail(email, code);
    } catch {
        await prisma.otp.deleteMany({ where: { id: record.id } });
        throw new Error('Email delivery failed');
    }
}
