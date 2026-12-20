import express from 'express';
import {
    createPaymentOrder,
    getPaymentStatus,
    reconcilePayment,
    verifyPayment,
} from '../controllers/paymentController';
import { authenticate } from '../middleware/auth';

const router = express.Router();

// POST /api/payment/create-order - Creates a Cashfree order from DB price, returns paymentSessionId & merchantOrderId
router.post('/create-order', authenticate, createPaymentOrder);

// POST /api/payment/verify - Verifies Cashfree order status server-to-server and grants access on COMPLETED
router.post('/verify', authenticate, verifyPayment);

// GET /api/payment/status/:merchantOrderId - Authenticated payment status check for the owning user
router.get('/status/:merchantOrderId', authenticate, getPaymentStatus);

// POST /api/payment/reconcile - Server-to-server reconciliation by high-entropy merchantOrderId (status only)
router.post('/reconcile', reconcilePayment);

export default router;
