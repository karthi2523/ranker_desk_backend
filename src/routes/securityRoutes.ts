import express from 'express';
import { authenticate } from '../middleware/auth';
import { logSecurityEvent } from '../controllers/securityController';

const router = express.Router();

router.post('/events', authenticate, logSecurityEvent);

export default router;
