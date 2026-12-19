import { handleKnownError } from '../middleware/errors';
import { Response } from 'express';
import { AuthRequest } from '../middleware/auth';
import prisma from '../utils/prisma';

export const logSecurityEvent = async (req: AuthRequest, res: Response) => {
    try {
        const { eventType, metadata } = req.body;
        const userId = req.user?.userId;

        if (!userId) {
            return res.status(401).json({ message: 'Unauthorized' });
        }

        if (!eventType) {
            return res.status(400).json({ message: 'Missing eventType' });
        }

        const ip = req.ip || req.headers['x-forwarded-for'] || 'unknown';

        await prisma.securityEvent.create({
            data: {
                userId,
                eventType,
                metadata: {
                    ...(metadata || {}),
                    ip,
                    userAgent: req.headers['user-agent'] || 'unknown',
                }
            }
        });

        // Optionally, if the event is severe (like DevTools or Screenshot attempt), create a Notification
        if (['DEV_TOOLS_DETECTED', 'SCREENSHOT_ATTEMPT'].includes(eventType)) {
            await prisma.notification.create({
                data: {
                    userId,
                    title: 'Security Alert',
                    message: `A suspicious action (${eventType}) was detected on your account.`,
                    type: 'ALERT'
                }
            });
        }

        res.status(201).json({ message: 'Event logged successfully' });
    } catch (error) {
        if (handleKnownError(error, res)) return;

        res.status(500).json({ message: 'Internal server error' });
    }
};
