import express from 'express';
import { listNotifications, markAsRead, clearNotifications } from '../controllers/notificationController';
import { authenticate } from '../middleware/auth';

const router = express.Router();

router.get('/', authenticate, listNotifications);
router.patch('/:id/read', authenticate, markAsRead);
router.delete('/', authenticate, clearNotifications);

export default router;
