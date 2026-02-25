import express from 'express';
<<<<<<< HEAD
import { listPackages, createPackage, getPackage, deletePackage, updatePackage } from '../controllers/packageController';
=======
import { listPackages, createPackage, getPackage } from '../controllers/packageController';
>>>>>>> a29548e5749e0ca338d3f7775b1a5a6c6f6919b7
import { authenticate, requireAdmin } from '../middleware/auth';

const router = express.Router();

router.get('/', listPackages); // Public listing
router.get('/:id', authenticate, getPackage); // Details + Access Check
router.post('/', authenticate, requireAdmin, createPackage); // Admin Create
<<<<<<< HEAD
router.patch('/:id', authenticate, requireAdmin, updatePackage); // Admin Update
router.delete('/:id', authenticate, requireAdmin, deletePackage); // Admin Delete
=======
>>>>>>> a29548e5749e0ca338d3f7775b1a5a6c6f6919b7

export default router;
