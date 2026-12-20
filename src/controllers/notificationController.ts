import type { Response } from 'express';
import type { AuthRequest } from '../middleware/auth';
import { categories } from '../services/notifications';
import prisma from '../utils/prisma';
import { listOptions } from '../utils/list';

const allowed = new Set(['page', 'limit', 'sort', 'category', 'includeMeta', 'unreadOnly']);
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

function owned(handler: (req: AuthRequest, res: Response, userId: string, id: string) => Promise<unknown>, list = false) {
    return async (req: AuthRequest, res: Response) => {
        const userId = req.user?.userId;
        if (!userId) return res.status(401).json({ message: 'Unauthorized' });
        const id = req.params.id;
        if (id !== undefined && (typeof id !== 'string' || !uuid.test(id))) {
            return res.status(400).json({ message: 'Invalid notification ID' });
        }
        if (Object.keys(req.query).some(key => !list || !allowed.has(key))) {
            return res.status(400).json({ message: 'Invalid notification query' });
        }
        res.set('Cache-Control', 'private, no-store');
        return handler(req, res, userId, id?.toLowerCase());
    };
}

export const listNotifications = owned(async (req, res, userId) => {
    // Page, limit and sort are validated by the shared API middleware.
    const { category, unreadOnly, includeMeta } = req.query;
    if ([unreadOnly, includeMeta].some(v => v !== undefined && v !== 'true' && v !== 'false') ||
        (category !== undefined && !categories.some(value => value === category))) {
        return res.status(400).json({ message: 'Invalid notification filter' });
    }
    const page = Number(req.query.page || 1);
    const limit = Number(req.query.limit || 50);
    const where = { userId, ...(typeof category === 'string' && { category }), ...(unreadOnly === 'true' && { isRead: false }) };
    const query = prisma.notification.findMany({
        where, omit: { eventKey: true }, orderBy: listOptions(req).orderBy, take: limit, skip: (page - 1) * limit
    });
    if (includeMeta !== 'true') return res.json(await query);
    const [notifications, total, unreadCount] = await prisma.$transaction([
        query, prisma.notification.count({ where }), prisma.notification.count({ where: { userId, isRead: false } })
    ], { isolationLevel: 'RepeatableRead' });
    res.json({ notifications, unreadCount, pagination: {
        page, limit, total, totalPages: Math.ceil(total / limit), hasMore: page * limit < total
    } });
}, true);

export const unreadCount = owned(async (_req, res, userId) => {
    res.json({ unreadCount: await prisma.notification.count({ where: { userId, isRead: false } }) });
});

const notFound = (res: Response) => res.status(404).json({ message: 'Notification not found' });

export const markAsRead = owned(async (_req, res, userId, id) => {
    const { count } = await prisma.notification.updateMany({
        where: { userId, id, isRead: false }, data: { isRead: true, readAt: new Date() }
    });
    if (!count && !await prisma.notification.count({ where: { userId, id } })) return notFound(res);
    res.json({ message: 'Notification marked as read', updatedCount: count });
});

export const readAll = owned(async (_req, res, userId) => {
    const { count } = await prisma.notification.updateMany({
        where: { userId, isRead: false }, data: { isRead: true, readAt: new Date() }
    });
    res.json({ message: 'Notifications marked as read', updatedCount: count });
});

export const deleteNotification = owned(async (_req, res, userId, id) => {
    const { count } = await prisma.notification.deleteMany({ where: { userId, id } });
    if (!count) return notFound(res);
    res.json({ message: 'Notification deleted', deletedCount: count });
});

export const clearNotifications = owned(async (_req, res, userId) => {
    const { count } = await prisma.notification.deleteMany({ where: { userId } });
    res.json({ message: 'Notifications cleared', deletedCount: count });
});
