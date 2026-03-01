import express from 'express';
import { createPaymentOrder, verifyPayment } from '../controllers/paymentController';
import { authenticate } from '../middleware/auth';

const router = express.Router();

// POST /api/payment/create-order - Initializes a Razorpay order, returns order_id to frontend
router.post('/create-order', authenticate, createPaymentOrder);

// POST /api/payment/verify - Verifies HMAC-SHA256 signature and finalizes the DB order
router.post('/verify', authenticate, verifyPayment);

export default router;
