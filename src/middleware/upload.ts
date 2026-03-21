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
    if (file.mimetype === 'application/pdf') {
        cb(null, true);
    } else {
        cb(new Error('Only PDF files are allowed!'));
    }
};

export const upload = multer({
    storage: storage,
    fileFilter: fileFilter,
    limits: { fileSize: 500 * 1024 * 1024 } // 500MB limit
});
