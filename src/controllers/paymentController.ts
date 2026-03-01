import { Response } from 'express';
import Razorpay from 'razorpay';
import crypto from 'crypto';
import prisma from '../utils/prisma';
import { AuthRequest } from '../middleware/auth';
import { createNotification } from './notificationController';

// Lazy initialization of Razorpay to prevent crash if env vars are missing during early module load
const getRazorpay = () => {
    const key_id = process.env.RAZORPAY_KEY_ID;
    const key_secret = process.env.RAZORPAY_KEY_SECRET;

    if (!key_id || !key_secret) {
        throw new Error('RAZORPAY_KEY_ID or RAZORPAY_KEY_SECRET is missing in environment variables');
    }

    return new Razorpay({ key_id, key_secret });
};

/**
 * STEP 1: Create a Razorpay order.
 * Called when user clicks "Confirm & Pay". Returns an order_id the frontend uses 
 * to open the Razorpay checkout modal. The actual DB order is NOT finalized yet.
 */
export const createPaymentOrder = async (req: AuthRequest, res: Response) => {
    try {
        const userId = req.user?.userId;
        if (!userId) return res.status(401).json({ message: 'Unauthorized' });

        const { materialId, packageId } = req.body;

        if (!materialId && !packageId) {
            return res.status(400).json({ message: 'Missing materialId or packageId' });
        }

        let itemTitle = '';
        let itemPrice = 0;

        if (materialId) {
            const material = await prisma.material.findUnique({ where: { id: materialId } });
            if (!material || !material.isActive) {
                return res.status(404).json({ message: 'Material not found' });
            }
            itemTitle = material.title;
            itemPrice = material.price;

            const existing = await prisma.order.findFirst({ where: { userId, materialId, status: 'COMPLETED' } });
            if (existing) return res.status(400).json({ message: 'Material already purchased' });
        } else if (packageId) {
            const pkg = await prisma.package.findUnique({ where: { id: packageId } });
            if (!pkg || !pkg.isActive) {
                return res.status(404).json({ message: 'Package not found' });
            }
            itemTitle = pkg.title;
            itemPrice = pkg.price;

            const existing = await prisma.order.findFirst({ where: { userId, packageId, status: 'COMPLETED' } });
            if (existing) return res.status(400).json({ message: 'Package already purchased' });
        }

        // Razorpay amounts are in paise (INR * 100)
        const amountInPaise = Math.round(itemPrice * 100);

        const razorpayOrder = await getRazorpay().orders.create({
            amount: amountInPaise,
            currency: 'INR',
            receipt: `receipt_${Date.now()}`,
            notes: {
                userId,
                materialId: materialId || '',
                packageId: packageId || '',
                itemTitle,
            },
        });

        res.json({
            orderId: razorpayOrder.id,
            amount: razorpayOrder.amount,
            currency: razorpayOrder.currency,
            keyId: process.env.RAZORPAY_KEY_ID,
            itemTitle,
        });
    } catch (error) {
        console.error('[Payment] createPaymentOrder error:', error);
        res.status(500).json({ message: 'Failed to initiate payment' });
    }
};

/**
 * STEP 2: Verify payment signature after Razorpay checkout success.
 * Razorpay sends back: razorpay_order_id, razorpay_payment_id, razorpay_signature.
 * We verify the HMAC-SHA256 signature using our secret key. ONLY IF signature is valid
 * do we create the COMPLETED order in our DB. This prevents fake/forged payment confirmations.
 */
export const verifyPayment = async (req: AuthRequest, res: Response) => {
    try {
        const userId = req.user?.userId;
        if (!userId) return res.status(401).json({ message: 'Unauthorized' });

        const {
            razorpay_order_id,
            razorpay_payment_id,
            razorpay_signature,
            materialId,
            packageId,
        } = req.body;

        if (!razorpay_order_id || !razorpay_payment_id || !razorpay_signature) {
            return res.status(400).json({ message: 'Missing payment verification fields' });
        }

        // --- SECURITY: Cryptographic HMAC-SHA256 Signature Verification ---
        const expectedSignature = crypto
            .createHmac('sha256', process.env.RAZORPAY_KEY_SECRET!)
            .update(`${razorpay_order_id}|${razorpay_payment_id}`)
            .digest('hex');

        if (expectedSignature !== razorpay_signature) {
            console.warn(`[Payment] INVALID SIGNATURE for user ${userId}. Possible fraud attempt.`);
            return res.status(403).json({ message: 'Payment verification failed. Invalid signature.' });
        }
        // --- END SECURITY CHECK ---

        let itemTitle = '';
        let itemPrice = 0;

        if (materialId) {
            const material = await prisma.material.findUnique({ where: { id: materialId } });
            if (!material) return res.status(404).json({ message: 'Material not found' });
            itemTitle = material.title;
            itemPrice = material.price;
        } else if (packageId) {
            const pkg = await prisma.package.findUnique({ where: { id: packageId } });
            if (!pkg) return res.status(404).json({ message: 'Package not found' });
            itemTitle = pkg.title;
            itemPrice = pkg.price;
        }

        // Double-check for duplicate completions (idempotency guard)
        if (materialId) {
            const existing = await prisma.order.findFirst({ where: { userId, materialId, status: 'COMPLETED' } });
            if (existing) return res.status(400).json({ message: 'Material already purchased' });
        } else if (packageId) {
            const existing = await prisma.order.findFirst({ where: { userId, packageId, status: 'COMPLETED' } });
            if (existing) return res.status(400).json({ message: 'Package already purchased' });
        }

        // Signature is VALID. Finalize and record the order in DB.
        const order = await prisma.order.create({
            data: {
                userId,
                materialId: materialId || undefined,
                packageId: packageId || undefined,
                amount: itemPrice,
                status: 'COMPLETED',
            },
        });

        await createNotification(
            userId,
            'Payment Successful!',
            `You have successfully unlocked: ${itemTitle}. Access it in your vault.`,
            'SUCCESS'
        );

        // Send invoice email
        const user = await prisma.user.findUnique({ where: { id: userId } });
        if (user?.email) {
            const { sendInvoiceEmail } = require('../utils/email');
            sendInvoiceEmail(user.email, user.name || 'Student', order.id, itemTitle, itemPrice, order.createdAt);
        }

        res.status(201).json({ message: 'Payment verified and order confirmed', order });
    } catch (error) {
        console.error('[Payment] verifyPayment error:', error);
        res.status(500).json({ message: 'Payment verification failed on server' });
    }
};
