import { readAuthCookie } from '../utils/authCookie';
import { thumbnails } from '../middleware/thumbnails';
import { validateProduct } from '../middleware/validate';
import express from 'express';
import { listPackages, createPackage, getPackage, deletePackage, updatePackage, streamPackageFile } from '../controllers/packageController';
import { authenticate, requireAdmin } from '../middleware/auth';

const router = express.Router();

import { upload } from '../middleware/upload';

const packageUpload = upload.fields([
    { name: 'thumbnail', maxCount: 1 },
    { name: 'files' },
    { name: 'fileThumbnails' }
]);

router.get('/', (req, res, next) => (req.headers.authorization || readAuthCookie(req)) ? authenticate(req, res, next) : next(), listPackages); // Public listing
router.get('/files/:fileId/stream', authenticate, streamPackageFile); // Stream file
router.get('/:id', authenticate, getPackage); // Details + Access Check
router.post('/', authenticate, requireAdmin, packageUpload, validateProduct, thumbnails, createPackage); // Admin Create
router.patch('/:id', authenticate, requireAdmin, packageUpload, validateProduct, thumbnails, updatePackage); // Admin Update
router.delete('/:id', authenticate, requireAdmin, deletePackage); // Admin Delete

export default router;
