import express from 'express';
import {
    register,
    login,
    logout,
    getMe,
    getSessions,
    listUsers,
    verifyOtp,
    resendOtp,
    verifyLogin2fa,
    requestPasswordChange,
    completePasswordChange,
    deleteUser,
    updateUserRole,
    updateProfile,
    revokeSession
} from '../controllers/authController';
import { authenticate, requireAdmin } from '../middleware/auth';

const router = express.Router();

router.put('/update-profile', authenticate, updateProfile);

router.post('/register', register);
router.post('/login', login);
router.post('/verify-otp', verifyOtp);
router.post('/resend-otp', resendOtp);
router.post('/verify-login-2fa', verifyLogin2fa);
router.post('/logout', authenticate, logout);
router.post('/request-password-change', authenticate, requestPasswordChange);
router.post('/complete-password-change', authenticate, completePasswordChange);
router.get('/me', authenticate, getMe);
router.get('/sessions', authenticate, getSessions);
router.put('/sessions/:id/revoke', authenticate, revokeSession);
router.get('/users', authenticate, requireAdmin, listUsers);
router.patch('/users/:id/role', authenticate, requireAdmin, updateUserRole);
router.delete('/users/:id', authenticate, requireAdmin, deleteUser);

export default router;
