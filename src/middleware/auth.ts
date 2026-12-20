import { Request, Response, NextFunction } from 'express';
import { verifyToken, sessionHash, TokenPayload } from '../utils/jwt';
import { clearAuthCookie, readAuthCookie } from '../utils/authCookie';
import prisma from '../utils/prisma';



export interface AuthRequest extends Request {
    user?: TokenPayload;
}

export const authenticate = async (req: AuthRequest, res: Response, next: NextFunction) => {
    const authHeader = req.headers.authorization;
    const bearerToken = authHeader?.startsWith('Bearer ') ? authHeader.split(' ')[1] : null;
    const cookieToken = readAuthCookie(req);
    const token = bearerToken || cookieToken;

    if (!token) {
        return res.status(401).json({ message: 'Unauthorized: No token provided' });
    }

    const payload = verifyToken(token);

    if (!payload) {
        if (!bearerToken && cookieToken) clearAuthCookie(req, res);
        return res.status(401).json({ message: 'Unauthorized: Invalid or expired token' });
    }

    // Check if user has an active session
    const activeSession = await prisma.session.findFirst({
        select: { id: true },
        where: { tokenHash: sessionHash(payload.sid), user: { isVerified: true, role: payload.role }, userId: payload.userId, isActive: true, expiresAt: { gt: new Date() } }
    });

    if (!activeSession) {
        if (!bearerToken && cookieToken) clearAuthCookie(req, res);
        return res.status(401).json({ message: 'Unauthorized: Session invalidated or expired' });
    }

    req.user = payload;
    next();
};

export const requireAdmin = (req: AuthRequest, res: Response, next: NextFunction) => {
    if (req.user?.role !== 'ADMIN') {
        return res.status(403).json({ message: 'Forbidden: Admin access required' });
    }
    next();
};
