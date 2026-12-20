import { firstFileCover, withPackageCover } from '../utils/packageCover';
import { listOptions } from '../utils/list';
import { handleKnownError } from '../middleware/errors';
import { Response } from 'express';
import prisma from '../utils/prisma';
import { AuthRequest } from '../middleware/auth';
import { notifyOrder } from '../services/notifications';

export const createOrder = async (req: AuthRequest, res: Response) => {
    try {
        const userId = req.user?.userId;
        const { materialId, packageId } = req.body;

        if (!userId) {
            return res.status(401).json({ message: 'Unauthorized' });
        }

        if (!materialId && !packageId) {
            return res.status(400).json({ message: 'Missing materialId or packageId' });
        }

        if (materialId && packageId) {
            return res.status(400).json({ message: 'Provide either materialId or packageId, not both' });
        }

        let itemTitle = '';
        let itemPrice = 0;

        // Check if already purchased
        if (materialId) {
            const material = await prisma.material.findUnique({ where: { id: materialId } });
            if (!material?.isActive) return res.status(404).json({ message: 'Material not found' });
            itemTitle = material.title;
            itemPrice = material.price;

            const existingOrder = await prisma.order.findFirst({
                where: { userId, materialId, status: 'COMPLETED' }
            });

            if (existingOrder) {
                return res.status(400).json({ message: 'Material already purchased' });
            }
        } else if (packageId) {
            const pkg = await prisma.package.findUnique({ where: { id: packageId } });
            if (!pkg?.isActive || pkg.visibility !== 'PUBLIC') return res.status(404).json({ message: 'Package not found' });
            itemTitle = pkg.title;
            itemPrice = pkg.price;

            const existingOrder = await prisma.order.findFirst({
                where: { userId, packageId, status: 'COMPLETED' }
            });

            if (existingOrder) {
                return res.status(400).json({ message: 'Package already purchased' });
            }
        }

        if (itemPrice !== 0) return res.status(402).json({ message: 'Payment required' });
        const order = await prisma.$transaction(async tx => {
            await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${userId} FOR UPDATE`;
            const item = materialId ? { materialId } : { packageId };
            const pending = await tx.order.findFirst({ where: { userId, ...item, status: 'PENDING' } });
            if (pending) return null;
            if (materialId) {
                await tx.$queryRaw`SELECT id FROM "Material" WHERE id = ${materialId} FOR SHARE`;
            } else {
                await tx.$queryRaw`SELECT id FROM "Package" WHERE id = ${packageId} FOR SHARE`;
            }
            const available = materialId
                ? await tx.material.findFirst({ where: { id: materialId, price: 0, isActive: true } })
                : await tx.package.findFirst({ where: { id: packageId, price: 0, isActive: true, visibility: 'PUBLIC' } });
            if (!available) return null;
            const created = await tx.order.create({ data: { userId, ...item, amount: 0, status: 'COMPLETED' } });
            await notifyOrder(tx, created);
            return created;
        });
        if (!order) return res.status(409).json({ message: 'Checkout or item changed. Refresh and retry.' });

        // Send Email Invoice
        const user = await prisma.user.findUnique({ where: { id: userId } });
        if (user && user.email) {
            const { sendInvoiceEmail } = require('../utils/email');
            sendInvoiceEmail(
                user.email,
                user.name || 'Student',
                order.id,
                itemTitle,
                itemPrice,
                order.createdAt
            );
        }

        res.status(201).json(order);
    } catch (error) {
        if (handleKnownError(error, res)) return;
        res.status(500).json({ message: 'Server error' });
    }
};

export const listOrders = async (req: AuthRequest, res: Response) => {
    try {
        const userId = req.user?.userId;
        const orders = await prisma.order.findMany({
            ...listOptions(req),
            where: { userId },
            include: {
                material: {
                    select: { title: true, price: true, thumbnail: true }
                },
                package: {
                    select: { title: true, price: true, thumbnail: true, packageFiles: firstFileCover }
                }
            },
        });
        res.json(orders.map(({ paymentSessionId: _session, ...order }) => ({
            ...order, package: order.package && withPackageCover(order.package)
        })));
    } catch (error) {
        if (handleKnownError(error, res)) return;
        res.status(500).json({ message: 'Server error' });
    }
};

// Admin: List All Orders
export const adminListOrders = async (req: AuthRequest, res: Response) => {
    try {
        const orders = await prisma.order.findMany({
            ...listOptions(req),
            include: {
                user: { select: { email: true, name: true } },
                material: { select: { title: true } },
                package: { select: { title: true } }
            },
        });
        res.json(orders.map(({ paymentSessionId: _session, ...order }) => order));
    } catch (error) {
        if (handleKnownError(error, res)) return;
        res.status(500).json({ message: 'Server error' });
    }
};
