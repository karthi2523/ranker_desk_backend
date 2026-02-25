import express from 'express';
import { listPackages, createPackage, getPackage, deletePackage, updatePackage } from '../controllers/packageController';
import { authenticate, requireAdmin } from '../middleware/auth';

const router = express.Router();

router.get('/', listPackages); // Public listing
router.get('/:id', authenticate, getPackage); // Details + Access Check
router.post('/', authenticate, requireAdmin, createPackage); // Admin Create
router.patch('/:id', authenticate, requireAdmin, updatePackage); // Admin Update
router.delete('/:id', authenticate, requireAdmin, deletePackage); // Admin Delete

export default router;
