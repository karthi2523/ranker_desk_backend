import multer from 'multer';
import path from 'path';
import { v4 as uuidv4 } from 'uuid';
import fs from 'fs';

const STORAGE_ROOT = path.join(__dirname, '../../storage');

// storage configuration
const storage = multer.diskStorage({
    destination: (req, file, cb) => {
        let uploadPath = STORAGE_ROOT;
        if (file.fieldname === 'secureFile') {
            uploadPath = path.join(STORAGE_ROOT, 'secure');
        } else if (file.fieldname === 'demoFile') {
            uploadPath = path.join(STORAGE_ROOT, 'public');
        } else if (file.fieldname === 'thumbnail') {
            uploadPath = path.join(STORAGE_ROOT, 'packages', 'thumbnails');
        } else if (file.fieldname === 'files') {
            uploadPath = path.join(STORAGE_ROOT, 'packages', 'files');
        }

        // Ensure dir exists
        if (!fs.existsSync(uploadPath)) {
            fs.mkdirSync(uploadPath, { recursive: true });
        }

        cb(null, uploadPath);
    },
    filename: (req, file, cb) => {
        const uniqueSuffix = uuidv4();
        const ext = path.extname(file.originalname);
        cb(null, `${file.fieldname}-${uniqueSuffix}${ext}`);
    }
});

const fileFilter = (req: any, file: Express.Multer.File, cb: multer.FileFilterCallback) => {
    const allowedMimeTypes = [
        'application/pdf',
        'image/jpeg', 'image/png', 'image/webp',
        'video/mp4', 'video/quicktime',
        'audio/mpeg', 'audio/wav',
        'application/zip', 'application/x-zip-compressed'
    ];

    if (allowedMimeTypes.includes(file.mimetype)) {
        cb(null, true);
    } else {
        cb(new Error(`File type ${file.mimetype} is not allowed!`));
    }
};

export const upload = multer({
    storage: storage,
    fileFilter: fileFilter,
    limits: { fileSize: 1024 * 1024 * 1024 } // 1GB limit for videos
});
