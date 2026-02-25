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
<<<<<<< HEAD
    completePasswordChange,
    deleteUser,
    updateUserRole,
    updateProfile,
    revokeSession
=======
    completePasswordChange
>>>>>>> a29548e5749e0ca338d3f7775b1a5a6c6f6919b7
} from '../controllers/authController';
import { authenticate, requireAdmin } from '../middleware/auth';

const router = express.Router();

<<<<<<< HEAD
router.put('/update-profile', authenticate, updateProfile);

=======
>>>>>>> a29548e5749e0ca338d3f7775b1a5a6c6f6919b7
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
<<<<<<< HEAD
router.put('/sessions/:id/revoke', authenticate, revokeSession);
router.get('/users', authenticate, requireAdmin, listUsers);
router.patch('/users/:id/role', authenticate, requireAdmin, updateUserRole);
router.delete('/users/:id', authenticate, requireAdmin, deleteUser);
=======
router.get('/users', authenticate, requireAdmin, listUsers);
>>>>>>> a29548e5749e0ca338d3f7775b1a5a6c6f6919b7

export default router;
