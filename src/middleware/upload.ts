import multer from 'multer';
import path from 'path';
import { v4 as uuidv4 } from 'uuid';
import fs from 'fs';

const STORAGE_ROOT = process.env.STORAGE_ROOT || path.join(__dirname, '../../storage');

// storage configuration
const storage = multer.diskStorage({
    destination: (_req, file, cb) => {
        let uploadPath = STORAGE_ROOT;
        if (file.fieldname === 'secureFile') {
            uploadPath = path.join(STORAGE_ROOT, 'secure');
        } else if (file.fieldname === 'demoFile') {
            uploadPath = path.join(STORAGE_ROOT, 'public');
        } else if (['thumbnail','fileThumbnails'].includes(file.fieldname)) {
            uploadPath = path.join(STORAGE_ROOT, 'staging');
        } else if (file.fieldname === 'files') {
            uploadPath = path.join(STORAGE_ROOT, 'packages', 'files');
        }

        // Ensure dir exists
        if (!fs.existsSync(uploadPath)) {
            fs.mkdirSync(uploadPath, { recursive: true });
        }

        cb(null, uploadPath);
    },
    filename: (_req, file, cb) => {
        const uniqueSuffix = uuidv4();
        const ext = file.fieldname === 'thumbnail' ? '.' + file.mimetype.split('/')[1] : path.extname(file.originalname);
        cb(null, `${file.fieldname}-${uniqueSuffix}${ext}`);
    }
});

const fileFilter = (_req: unknown, file: Express.Multer.File, cb: multer.FileFilterCallback) => {
    const allowedMimeTypes = [
        'application/pdf',
        'image/jpeg', 'image/png', 'image/webp',
        'video/mp4', 'video/quicktime',
        'audio/mpeg', 'audio/wav',
        'application/zip', 'application/x-zip-compressed'
    ];

    if (allowedMimeTypes.includes(file.mimetype)
        && (!['thumbnail','fileThumbnails'].includes(file.fieldname) || file.mimetype.startsWith('image/'))
        && (!['secureFile', 'demoFile'].includes(file.fieldname) || file.mimetype === 'application/pdf')) {
        cb(null, true);
    } else {
        cb(Object.assign(new Error('Unsupported upload'), { status: 415 }));
    }
};

export const upload = multer({
    storage: storage,
    fileFilter: fileFilter,
    limits: { files: 50, fields: 25, fileSize: 1024 * 1024 * 1024 } // 1GB limit for videos
});
