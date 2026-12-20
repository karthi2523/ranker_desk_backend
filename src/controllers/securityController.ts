import { createNotifications } from '../services/notifications';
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

        // Retain only known viewer diagnostics. Never persist arbitrary client metadata.
        const details: Record<string, string> = { ip: req.ip || 'unknown' };
        if (eventType === 'BLOCKED_SHORTCUT' && typeof metadata?.key === 'string' && /^[a-zA-Z]$|^F12$|^PrintScreen$/.test(metadata.key)) {
            details.key = metadata.key;
        }
        if (eventType === 'CLIPBOARD_ATTEMPT' && ['copy', 'cut', 'paste'].includes(metadata?.type)) {
            details.type = metadata.type;
        }

        await prisma.$transaction(async tx => {
            const severe = ['DEV_TOOLS_DETECTED', 'SCREENSHOT_ATTEMPT'].includes(eventType);
            if (severe) {
                await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${userId} FOR UPDATE`;
            }
            const recent = severe && await tx.securityEvent.findFirst({
                where: { userId, eventType, createdAt: { gte: new Date(Date.now() - 300_000) } },
                select: { id: true }
            });
            const event = await tx.securityEvent.create({
                data: { userId, eventType, metadata: details }
            });
            if (severe && !recent) {
                await createNotifications(tx, [userId], {
                    category: 'SECURITY', eventKey: 'security:' + event.id, actionUrl: '/dashboard/devices',
                    title: 'Security Alert', message: 'Suspicious activity detected: ' + eventType, type: 'ALERT'
                });
            }
        });

        res.status(201).json({ message: 'Event logged successfully' });
    } catch (error) {
        if (handleKnownError(error, res)) return;

        res.status(500).json({ message: 'Internal server error' });
    }
};
