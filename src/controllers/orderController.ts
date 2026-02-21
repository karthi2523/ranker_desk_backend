import { Response } from 'express';
import { PrismaClient } from '@prisma/client';
import prisma from '../utils/prisma';
import { AuthRequest } from '../middleware/auth';
import { createNotification } from './notificationController';

// const prisma = new PrismaClient(); // Removed local instantiation


export const createOrder = async (req: AuthRequest, res: Response) => {
    try {
        const userId = req.user?.userId;
        const { materialId } = req.body;

        if (!userId || !materialId) {
            return res.status(400).json({ message: 'Missing materialId' });
        }

        const material = await prisma.material.findUnique({ where: { id: materialId } });
        if (!material) return res.status(404).json({ message: 'Material not found' });

        // Check if already purchased
        const existingOrder = await prisma.order.findFirst({
            where: { userId, materialId, status: 'COMPLETED' }
        });

        if (existingOrder) {
            return res.status(400).json({ message: 'Material already purchased' });
        }

        // Create Order (Mock Payment Success)
        const order = await prisma.order.create({
            data: {
                userId,
                materialId,
                amount: material.price,
                status: 'COMPLETED',
            },
        });

        // Create Notification
        await createNotification(
            userId,
            'Purchase Successful!',
            `You have successfully purchased: ${material.title}. You can now access it in your vault.`,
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
                material.title,
                material.price,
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
                material: { select: { title: true } }
            },
            orderBy: { createdAt: 'desc' }
        });
        res.json(orders);
    } catch (error) {
        res.status(500).json({ message: 'Server error' });
    }
};
