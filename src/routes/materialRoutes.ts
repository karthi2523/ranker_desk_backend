import express from 'express';
import { listMaterials, getMaterial, streamMaterial, createMaterial, getDemo, deleteMaterial, updateMaterial } from '../controllers/materialController';
import { authenticate, requireAdmin } from '../middleware/auth';

const router = express.Router();

router.get('/', listMaterials); // Public listing
router.get('/:id/demo', getDemo); // Public demo download
router.get('/:id', authenticate, getMaterial); // Details + Access Check
router.get('/:id/stream', authenticate, streamMaterial); // Secure Stream
import { upload } from '../middleware/upload';
const uploadFields = upload.fields([{ name: 'secureFile', maxCount: 1 }, { name: 'demoFile', maxCount: 1 }]);
router.post('/', authenticate, requireAdmin, uploadFields, createMaterial); // Admin Create
router.patch('/:id', authenticate, requireAdmin, updateMaterial); // Admin Update
router.delete('/:id', authenticate, requireAdmin, deleteMaterial); // Admin Delete

export default router;
