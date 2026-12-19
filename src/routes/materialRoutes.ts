import { thumbnails } from '../middleware/thumbnails';
import { validateProduct } from '../middleware/validate';
import express from 'express';
import { listMaterials, getMaterial, streamMaterial, createMaterial, getDemo, deleteMaterial, updateMaterial, adminListMaterials, toggleMaterialStatus } from '../controllers/materialController';
import { authenticate, requireAdmin } from '../middleware/auth';

const router = express.Router();

router.get('/', listMaterials); // Public listing (active only)
router.get('/admin', authenticate, requireAdmin, adminListMaterials); // Admin: all materials (active + inactive)
router.get('/:id/demo', getDemo); // Public demo download
router.get('/:id', authenticate, getMaterial); // Details + Access Check
router.get('/:id/stream', authenticate, streamMaterial); // Secure Stream
import { upload } from '../middleware/upload';
const uploadFields = upload.fields([{ name: 'thumbnail', maxCount: 1 }, { name: 'secureFile', maxCount: 1 }, { name: 'demoFile', maxCount: 1 }]);
router.post('/', authenticate, requireAdmin, uploadFields, validateProduct, thumbnails, createMaterial); // Admin Create
router.patch('/:id/toggle', authenticate, requireAdmin, toggleMaterialStatus); // Admin: Toggle active/inactive
router.patch('/:id', authenticate, requireAdmin, upload.fields([{ name: 'thumbnail', maxCount: 1 }]), validateProduct, thumbnails, updateMaterial); // Admin Update
router.delete('/:id', authenticate, requireAdmin, deleteMaterial); // Admin Delete

export default router;
