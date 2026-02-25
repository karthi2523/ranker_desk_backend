import { Request, Response, NextFunction } from 'express';
import { verifyToken, TokenPayload } from '../utils/jwt';
import { PrismaClient } from '@prisma/client';
import prisma from '../utils/prisma';

// const prisma = new PrismaClient(); // Removed local instantiation


export interface AuthRequest extends Request {
    user?: TokenPayload;
}

export const authenticate = async (req: AuthRequest, res: Response, next: NextFunction) => {
    const authHeader = req.headers.authorization;
    if (!authHeader?.startsWith('Bearer ')) {
        return res.status(401).json({ message: 'Unauthorized: No token provided' });
    }

    const token = authHeader.split(' ')[1];
    const payload = verifyToken(token);

    if (!payload) {
        return res.status(401).json({ message: 'Unauthorized: Invalid or expired token' });
    }

    // Check if user has an active session
    const activeSession = await prisma.session.findFirst({
        where: { userId: payload.userId, isActive: true, expiresAt: { gt: new Date() } }
    });

    if (!activeSession) {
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
