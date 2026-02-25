import { Response } from 'express';
import { PrismaClient } from '@prisma/client';
import prisma from '../utils/prisma';
import { AuthRequest } from '../middleware/auth';
import { createNotification } from './notificationController';

// const prisma = new PrismaClient(); // Removed local instantiation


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
            if (!material) return res.status(404).json({ message: 'Material not found' });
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
            if (!pkg) return res.status(404).json({ message: 'Package not found' });
            itemTitle = pkg.title;
            itemPrice = pkg.price;

            const existingOrder = await prisma.order.findFirst({
                where: { userId, packageId, status: 'COMPLETED' }
            });

            if (existingOrder) {
                return res.status(400).json({ message: 'Package already purchased' });
            }
        }

        // Create Order (Mock Payment Success)
        const order = await prisma.order.create({
            data: {
                userId,
                materialId: materialId || undefined,
                packageId: packageId || undefined,
                amount: itemPrice,
                status: 'COMPLETED',
            },
        });

        // Create Notification
        await createNotification(
            userId,
            'Purchase Successful!',
            `You have successfully purchased: ${itemTitle}. You can now access it in your vault.`,
            'SUCCESS'
        );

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
        res.status(500).json({ message: 'Server error' });
    }
};

export const listOrders = async (req: AuthRequest, res: Response) => {
    try {
        const userId = req.user?.userId;
        const orders = await prisma.order.findMany({
            where: { userId },
            include: {
                material: {
                    select: { title: true, price: true }
                },
                package: {
                    select: { title: true, price: true }
                }
            },
            orderBy: { createdAt: 'desc' }
        });
        res.json(orders);
    } catch (error) {
        res.status(500).json({ message: 'Server error' });
    }
};

// Admin: List All Orders
export const adminListOrders = async (req: AuthRequest, res: Response) => {
    try {
        const orders = await prisma.order.findMany({
            include: {
                user: { select: { email: true, name: true } },
                material: { select: { title: true } },
                package: { select: { title: true } }
            },
            orderBy: { createdAt: 'desc' }
        });
        res.json(orders);
    } catch (error) {
        res.status(500).json({ message: 'Server error' });
    }
};
