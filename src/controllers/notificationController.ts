import { listOptions } from '../utils/list';
import { handleKnownError } from '../middleware/errors';
import { Response } from 'express';
import prisma from '../utils/prisma';
import { AuthRequest } from '../middleware/auth';

export const listNotifications = async (req: AuthRequest, res: Response) => {
    try {
        const userId = req.user?.userId;
        if (!userId) return res.status(401).json({ message: 'Unauthorized' });

        const notifications = await prisma.notification.findMany({
            ...listOptions(req, 50),
            where: { userId },
        });

        res.json(notifications);
    } catch (error) {
        if (handleKnownError(error, res)) return;
        res.status(500).json({ message: 'Server error' });
    }
};

export const markAsRead = async (req: AuthRequest, res: Response) => {
    try {
        const { id } = req.params;
        const userId = req.user?.userId;

        await prisma.notification.updateMany({
            where: { id: id as string, userId },
            data: { isRead: true }
        });

        res.json({ message: 'Notification marked as read' });
    } catch (error) {
        if (handleKnownError(error, res)) return;
        res.status(500).json({ message: 'Server error' });
    }
};

export const clearNotifications = async (req: AuthRequest, res: Response) => {
    try {
        const userId = req.user?.userId;
        if (!userId) return res.status(401).json({ message: 'Unauthorized' });

        await prisma.notification.deleteMany({
            where: { userId }
        });

        res.json({ message: 'Notifications cleared' });
    } catch (error) {
        if (handleKnownError(error, res)) return;
        res.status(500).json({ message: 'Server error' });
    }
};

// Helper function to create notifications (internal use)
export const createNotification = async (userId: string, title: string, message: string, type: string = 'INFO') => {
    try {
        return await prisma.notification.create({
            data: { userId, title, message, type }
        });
    } catch (error) {
        console.error('Notification delivery failed');
    }
};

// Broadcast notification to all users (e.g., for new uploads)
export const broadcastNotification = async (title: string, message: string, type: string = 'INFO') => {
    try {
        const users = await prisma.user.findMany({ select: { id: true } });
        const notifications = users.map(user => ({
            userId: user.id,
            title,
            message,
            type
        }));

        await prisma.notification.createMany({
            data: notifications
        });
    } catch (error) {
        console.error('Notification delivery failed');
    }
};
