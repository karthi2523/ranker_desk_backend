import { randomUUID } from 'node:crypto';
import type { Order, Prisma } from '@prisma/client';
import prisma from '../utils/prisma';

export const categories = ['GENERAL', 'ACCOUNT', 'SECURITY', 'MATERIAL', 'PACKAGE', 'PAYMENT', 'SALE'] as const;
const routes = new Set(['/dashboard/orders', '/dashboard/vault', '/dashboard/store', '/dashboard/sales', '/dashboard/devices']);
type Event = {
    category: typeof categories[number];
    eventKey: string;
    title: string;
    message: string;
    type: string;
    referenceId?: string;
    actionUrl?: string;
};

export function createNotifications(db: Prisma.TransactionClient, recipients: string[], event: Event) {
    if (!event.eventKey.trim() || (event.actionUrl !== undefined && !routes.has(event.actionUrl))) {
        throw new Error('Invalid notification event');
    }
    return db.notification.createMany({
        data: recipients.map(userId => ({ ...event, userId })),
        skipDuplicates: true
    });
}

async function broadcast(db: Prisma.TransactionClient, role: 'USER' | 'ADMIN', event: Event) {
    let after: string | undefined;
    for (;;) {
        const users: { id: string }[] = await db.user.findMany({
            where: { role, isVerified: true, ...(after ? { id: { gt: after } } : {}) },
            select: { id: true }, orderBy: { id: 'asc' }, take: 200
        });
        if (users.length) await createNotifications(db, users.map(u => u.id), event);
        if (users.length < 200) return;
        after = users[users.length - 1].id;
    }
}

export async function notifyPublication(category: 'MATERIAL' | 'PACKAGE', referenceId: string) {
    const item = category === 'MATERIAL' ? 'study material' : 'package';
    await broadcast(prisma, 'USER', {
        category, referenceId, eventKey: category + ':published:' + referenceId,
        title: 'New ' + item, message: 'A new ' + item + ' is available in the store.',
        type: 'SUCCESS', actionUrl: '/dashboard/store'
    }).catch(() => console.error('Publication notification delivery failed'));
}

export async function notifyAccount(userId: string, title: string, message: string, type: string) {
    await createNotifications(prisma, [userId], {
        category: 'ACCOUNT', eventKey: 'account:' + randomUUID(), title, message, type
    }).catch(() => console.error('Account notification delivery failed'));
}

export async function notifyOrder(tx: Prisma.TransactionClient, order: Order) {
    const { id, userId, status, amount } = order;
    const texts = {
        COMPLETED: [amount ? 'Payment Successful!' : 'Purchase Successful!', 'Your purchase is available in your vault.', 'SUCCESS'],
        FAILED: ['Payment failed', 'Your payment failed. Check your order before retrying.', 'WARNING'],
        CANCELLED: ['Payment cancelled', 'Your payment was cancelled.', 'INFO'],
        EXPIRED: ['Payment expired', 'Your payment session expired. You can start a new checkout.', 'INFO'],
        REFUNDED: ['Payment refunded', 'Your refund has been confirmed.', 'INFO']
    };
    if (!Object.prototype.hasOwnProperty.call(texts, status)) return;
    const [title, message, type] = texts[status as keyof typeof texts];
    await createNotifications(tx, [userId], {
        category: 'PAYMENT', eventKey: 'order:' + id + ':' + status, referenceId: id,
        title, message, type, actionUrl: status === 'COMPLETED' ? '/dashboard/vault' : '/dashboard/orders'
    });
    if (status === 'COMPLETED' && amount > 0) {
        await broadcast(tx, 'ADMIN', {
            category: 'SALE', eventKey: 'sale:' + id, referenceId: id, actionUrl: '/dashboard/sales',
            title: 'New sale', message: 'A paid purchase was completed.', type: 'SUCCESS'
        });
    }
}
