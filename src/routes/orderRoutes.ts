import express from 'express';
import { createOrder, listOrders, adminListOrders } from '../controllers/orderController';
import { authenticate, requireAdmin } from '../middleware/auth';

const router = express.Router();

router.post('/', authenticate, createOrder); // Buy
router.get('/', authenticate, listOrders); // My Orders
router.get('/sales', authenticate, requireAdmin, adminListOrders); // Admin View

export default router;
