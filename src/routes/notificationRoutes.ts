import express from 'express';
import { unreadCount, readAll, deleteNotification, listNotifications, markAsRead, clearNotifications } from '../controllers/notificationController';
import { authenticate } from '../middleware/auth';

const router = express.Router();

router.get('/', authenticate, listNotifications);
router.get('/unread-count', authenticate, unreadCount);
router.patch('/read-all', authenticate, readAll);
router.delete('/:id', authenticate, deleteNotification);
router.patch('/:id/read', authenticate, markAsRead);
router.delete('/', authenticate, clearNotifications);

export default router;
