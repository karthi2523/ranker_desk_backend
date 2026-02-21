import { Request, Response } from 'express';
import bcrypt from 'bcryptjs';
import { PrismaClient } from '@prisma/client';
import prisma from '../utils/prisma';
import { generateTokens, generateDeviceFingerprint } from '../utils/jwt';
import { AuthRequest } from '../middleware/auth';
import { sendOtpEmail } from '../utils/email';
import { createNotification } from './notificationController';

// const prisma = new PrismaClient(); // Removed local instantiation


export const register = async (req: Request, res: Response) => {
    try {
        const { email, password, name, phone } = req.body;

        const existingUser = await prisma.user.findUnique({ where: { email } });
        if (existingUser) {
            return res.status(400).json({ message: 'User already exists' });
        }

        const passwordHash = await bcrypt.hash(password, 10);
        const user = await prisma.user.create({
            data: { email, passwordHash, name },
        });

        // Generate OTP
        const otpCode = Math.floor(100000 + Math.random() * 900000).toString();
        const expiresAt = new Date(Date.now() + 10 * 60 * 1000); // 10 minutes

        await prisma.otp.create({
            data: {
                email,
                code: otpCode,
                expiresAt,
            },
        });

        // Send Email
        await sendOtpEmail(email, otpCode);

        // Create Notification
        await createNotification(user.id, 'Verification Code Sent', 'Your email verification code has been sent to your inbox.', 'INFO');

        res.status(201).json({ message: 'User registered successfully. Please verify your email.', userId: user.id });
    } catch (error) {
        console.error(error);
        res.status(500).json({ message: 'Server error', error });
    }
};

export const verifyOtp = async (req: Request, res: Response) => {
    try {
        const { email, code } = req.body;

        const otpRecord = await prisma.otp.findFirst({
            where: { email, code },
            orderBy: { createdAt: 'desc' },
        });

        if (!otpRecord || otpRecord.expiresAt < new Date()) {
            return res.status(400).json({ message: 'Invalid or expired OTP' });
        }

        // Mark user as verified
        await prisma.user.update({
            where: { email },
            data: { isVerified: true },
        });

        // Clean up OTPs
        await prisma.otp.deleteMany({ where: { email } });

        res.json({ message: 'Email verified successfully' });
    } catch (error) {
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

        // Generate new OTP
        const otpCode = Math.floor(100000 + Math.random() * 900000).toString();
        const expiresAt = new Date(Date.now() + 10 * 60 * 1000);

        await prisma.otp.create({
            data: {
                email,
                code: otpCode,
                expiresAt,
            },
        });

        await sendOtpEmail(email, otpCode);

        // Create Notification
        await createNotification(user.id, 'New OTP Sent', 'A new verification code has been sent to your email.', 'INFO');

        res.json({ message: 'New OTP sent to your email' });
    } catch (error) {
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

        if (!user.isVerified) {
            // Generate and send OTP automatically on login attempt
            const otpCode = Math.floor(100000 + Math.random() * 900000).toString();
            const expiresAt = new Date(Date.now() + 10 * 60 * 1000);
            await prisma.otp.create({ data: { email, code: otpCode, expiresAt } });
            await sendOtpEmail(email, otpCode);

            return res.status(403).json({
                message: 'Account unverified. A new code has been sent to your email.',
                unverified: true
            });
        }

        // ADMIN 2FA: Enforce OTP for all Admin logins
        if (user.role === 'ADMIN') {
            const otpCode = Math.floor(100000 + Math.random() * 900000).toString();
            const expiresAt = new Date(Date.now() + 10 * 60 * 1000);
            await prisma.otp.create({ data: { email, code: otpCode, expiresAt } });
            await sendOtpEmail(email, otpCode);

            return res.json({
                message: 'Two-factor authentication required. Check your email.',
                require2FA: true
            });
        }

        // SINGLE SESSION ENFORCEMENT: Invalidate all other active sessions
        await prisma.session.updateMany({
            where: { userId: user.id, isActive: true },
            data: { isActive: false },
        });

        // Create or Update session
        const { deviceFingerprint: providedFingerprint } = req.body;
        const deviceFingerprint = providedFingerprint || generateDeviceFingerprint();
        const tokenPayload = { userId: user.id, role: user.role };
        const { accessToken, refreshToken } = generateTokens(tokenPayload);

        // Check if a session already exists for this device
        const existingSession = await prisma.session.findFirst({
            where: { userId: user.id, deviceFingerprint }
        });

        if (existingSession) {
            await prisma.session.update({
                where: { id: existingSession.id },
                data: {
                    tokenHash: refreshToken,
                    isActive: true, // Reactivate if it was logged out
                    lastActiveAt: new Date(),
                    expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000), // 7 days
                }
            });
        } else {
            await prisma.session.create({
                data: {
                    userId: user.id,
                    tokenHash: refreshToken,
                    deviceFingerprint,
                    isActive: true,
                    expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000), // 7 days
                },
            });
        }

        res.json({
            message: 'Login successful',
            accessToken,
            refreshToken,
            user: { id: user.id, email: user.email, name: user.name, role: user.role },
        });
    } catch (error) {
        console.error(error);
        res.status(500).json({ message: 'Server error' });
    }
};

export const verifyLogin2fa = async (req: Request, res: Response) => {
    try {
        const { email, code, deviceFingerprint: providedFingerprint } = req.body;

        const user = await prisma.user.findUnique({ where: { email } });
        if (!user) return res.status(404).json({ message: 'User not found' });

        const otpRecord = await prisma.otp.findFirst({
            where: { email, code },
            orderBy: { createdAt: 'desc' },
        });

        if (!otpRecord || otpRecord.expiresAt < new Date()) {
            return res.status(400).json({ message: 'Invalid or expired OTP' });
        }

        // Clean up OTPs
        await prisma.otp.deleteMany({ where: { email } });

        // SINGLE SESSION ENFORCEMENT: Invalidate all other active sessions
        await prisma.session.updateMany({
            where: { userId: user.id, isActive: true },
            data: { isActive: false },
        });

        const deviceFingerprint = providedFingerprint || generateDeviceFingerprint();
        const tokenPayload = { userId: user.id, role: user.role };
        const { accessToken, refreshToken } = generateTokens(tokenPayload);

        await prisma.session.create({
            data: {
                userId: user.id,
                tokenHash: refreshToken,
                deviceFingerprint,
                isActive: true,
                expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
            },
        });

        res.json({
            message: '2FA Verified',
            accessToken,
            user: { id: user.id, email: user.email, name: user.name, role: user.role },
        });
    } catch (error) {
        console.error(error);
        res.status(500).json({ message: 'Server error' });
    }
};

export const logout = async (req: AuthRequest, res: Response) => {
    try {
        const userId = req.user?.userId;
        if (userId) {
            // Ideally we should invalidate the specific session matching the token
            // For now, we invalidate all for the user to be safe/simple
            await prisma.session.updateMany({
                where: { userId, isActive: true },
                data: { isActive: false },
            });
        }
        res.json({ message: 'Logged out successfully' });
    } catch (error) {
        res.status(500).json({ message: 'Server error' });
    }
};

export const getMe = async (req: AuthRequest, res: Response) => {
    try {
        const userId = req.user?.userId;
        const user = await prisma.user.findUnique({
            where: { id: userId },
            select: { id: true, email: true, name: true, role: true }
        });
        res.json(user);
    } catch (error) {
        res.status(500).json({ message: 'Server error' });
    }
}

export const getSessions = async (req: AuthRequest, res: Response) => {
    try {
        const userId = req.user?.userId;
        const sessions = await prisma.session.findMany({
            where: { userId },
            orderBy: { lastActiveAt: 'desc' }
        });
        res.json(sessions);
    } catch (error) {
        res.status(500).json({ message: 'Server error' });
    }
}

export const listUsers = async (req: AuthRequest, res: Response) => {
    try {
        const users = await prisma.user.findMany({
            select: { id: true, email: true, name: true, role: true, createdAt: true },
            orderBy: { createdAt: 'desc' }
        });
        res.json(users);
    } catch (error) {
        res.status(500).json({ message: 'Server error' });
    }
}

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

        // Generate OTP
        const otpCode = Math.floor(100000 + Math.random() * 900000).toString();
        const expiresAt = new Date(Date.now() + 10 * 60 * 1000); // 10 minutes

        await prisma.otp.create({
            data: {
                email: user.email,
                code: otpCode,
                expiresAt,
            },
        });

        // Send Email
        await sendOtpEmail(user.email, otpCode);

        // Create Notification
        await createNotification(user.id, 'Password Change OTP', 'A verification code for your password change has been sent to your email.', 'WARNING');

        res.json({ message: 'Verification code sent to your email' });
    } catch (error) {
        console.error(error);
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
            where: { email: user.email, code },
            orderBy: { createdAt: 'desc' },
        });

        if (!otpRecord || otpRecord.expiresAt < new Date()) {
            return res.status(400).json({ message: 'Invalid or expired OTP' });
        }

        const passwordHash = await bcrypt.hash(newPassword, 10);
        await prisma.user.update({
            where: { id: userId },
            data: { passwordHash },
        });

        // Clean up OTPs
        await prisma.otp.deleteMany({ where: { email: user.email } });

        res.json({ message: 'Password updated successfully' });
    } catch (error) {
        console.error(error);
        res.status(500).json({ message: 'Server error' });
    }
};
