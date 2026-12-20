import { promises as fs } from 'node:fs';
import { RequestHandler } from 'express';

const required: Record<string, string[]> = {
    '/auth/register': ['email', 'password'],
    '/auth/login': ['email', 'password'],
    '/auth/resend-otp': ['email'],
    '/auth/verify-otp': ['email', 'code'],
    '/auth/verify-login-2fa': ['email', 'code'],
    '/auth/request-password-change': ['currentPassword'],
    '/auth/complete-password-change': ['code', 'newPassword'],
    '/security/events': ['eventType']
};

export const validate: RequestHandler = (req, res, next) => {
    if (req.method === 'GET' || req.method === 'HEAD') {
        const { page, limit, sort, q } = req.query;
        if ([page, limit].some(n => n !== undefined && (typeof n !== 'string' || !/^[1-9]\d{0,5}$/.test(n))) ||
            Number(limit) > 100 || (sort !== undefined && sort !== 'asc' && sort !== 'desc') ||
            (q !== undefined && (typeof q !== 'string' || q.length > 120))) {
            return res.status(400).json({ message: 'Invalid list parameters' });
        }
    }
    if (!['POST', 'PATCH', 'PUT'].includes(req.method)) return next();
    const path = req.path.toLowerCase().replace(/\/$/, '');
    if (path === '/notifications/read-all' || path === '/auth/logout' || path.endsWith('/revoke') || path.endsWith('/read') || path.endsWith('/toggle')) return next();
    if (req.is('multipart/form-data') && /^\/(packages|materials)(\/[^/]+)?$/.test(path)) return next();
    const body = req.body;
    const invalid = () => res.status(400).json({ message: 'Invalid or missing request fields' });
    if (!body || Array.isArray(body) || typeof body !== 'object') return invalid();
    for (const [key, value] of Object.entries(body)) {
        if (key === 'metadata' && path === '/security/events') continue;
        if (key === 'price' && typeof value === 'number') continue;
        if (key === 'forceLogin' && typeof value === 'boolean') continue;
        if (typeof value !== 'string' || key === 'forceLogin') return invalid();
    }
    if (required[path]?.some(key => !body[key]?.trim())) return invalid();
    if (body.email) body.email = body.email.trim();
    if (body.deviceFingerprint?.length > 256 || body.name?.length > 200 || body.phone?.length > 32 ||
        body.eventType?.length > 128 || Buffer.byteLength(body.password || '') > 72 || Buffer.byteLength(body.currentPassword || '') > 72) return invalid();
    if (body.email !== undefined && (body.email.length > 254 || !/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(body.email))) return invalid();
    if (body.code !== undefined && !/^\d{6}$/.test(body.code)) return invalid();
    const password = path === '/auth/register' ? body.password : body.newPassword;
    if (password !== undefined && (password.length < 6 || Buffer.byteLength(password) > 72)) return invalid();
    if (path === '/orders' || path === '/payment/create-order') {
        if (Object.keys(body).some(k => !['materialId','packageId'].includes(k)) ||
            !!body.materialId?.trim() === !!body.packageId?.trim()) return invalid();
    }
    if (path === '/payment/verify') {
        const hasItem = Boolean(body.materialId?.trim()) || Boolean(body.packageId?.trim());
        if (body.materialId && body.packageId) return invalid();
        if (Object.keys(body).some(k => !['merchantOrderId','materialId','packageId'].includes(k))) return invalid();
        if (body.merchantOrderId !== undefined && !/^[a-zA-Z0-9_-]{4,63}$/.test(body.merchantOrderId)) return invalid();
        if (!hasItem && !body.merchantOrderId) return invalid();
    }
    if (path === '/payment/reconcile') {
        if (Object.keys(body).length !== 1 || !/^RD_[a-f0-9]{32}$/.test(body.merchantOrderId || '')) return invalid();
    }
    next();
};

export const validateProduct: RequestHandler = async (req, res, next) => {
    if (req.files) {
        const uploads = Object.values(req.files).flat() as Express.Multer.File[];
        res.once('finish', () => {
            if (res.statusCode >= 400) {
                for (const file of uploads) fs.unlink(file.path).catch(() => console.error('Upload cleanup failed'));
            }
        });
        for (const file of uploads) {
            if (!await matchesSignature(file)) return res.status(415).json({ message: 'File content does not match its type' });
        }
    }
    for (const key of ['tags', 'filesToDelete', 'fileMetadata']) {
        if (req.body?.[key] === undefined) continue;
        try {
            const values = JSON.parse(req.body[key]);
            if (!Array.isArray(values) || values.some(v => key === 'fileMetadata'
                ? !v || typeof v.originalFilename !== 'string' || (v.sortOrder != null && (!Number.isInteger(v.sortOrder) || v.sortOrder < 0 || v.sortOrder > 2147483647)) || (v.hasThumbnail != null && typeof v.hasThumbnail !== 'boolean') || (v.displayName != null && typeof v.displayName !== 'string')
                : typeof v !== 'string')) throw new Error();
        } catch {
            return res.status(400).json({ message: 'Invalid package metadata' });
        }
    }
    const { price, title, visibility } = req.body || {};
    if (['title','description','category','visibility'].some(key => req.body?.[key] !== undefined && typeof req.body[key] !== 'string') ||
        (req.method === 'POST' && (!title || price == null)) ||
        (title !== undefined && (typeof title !== 'string' || !title.trim())) ||
        (price !== undefined && (!/^\d{1,8}(\.\d{1,2})?$/.test(String(price)) || typeof price === 'object')) ||
        (visibility !== undefined && !['PUBLIC','PRIVATE','DRAFT'].includes(visibility))) {
        return res.status(400).json({ message: 'Invalid title, price or visibility' });
    }
    next();
};

async function matchesSignature(file: Express.Multer.File) {
    const handle = await fs.open(file.path, 'r');
    const bytes = Buffer.alloc(16);
    try { await handle.read(bytes, 0, bytes.length, 0); } finally { await handle.close(); }
    const starts = (prefix: string) => bytes.subarray(0, prefix.length).toString('latin1') === prefix;
    const tag = (index: number) => bytes.toString('latin1', index, index + 4);
    switch (file.mimetype) {
        case 'application/pdf': return starts('%PDF-');
        case 'image/jpeg': return bytes.readUIntBE(0,3) === 0xffd8ff;
        case 'image/png': return bytes.subarray(0,8).toString('hex') === '89504e470d0a1a0a';
        case 'image/webp': return starts('RIFF') && tag(8) === 'WEBP';
        case 'video/mp4': return tag(4) === 'ftyp';
        case 'video/quicktime': return ['ftyp','moov','mdat','wide'].includes(tag(4));
        case 'audio/mpeg': return starts('ID3') || (bytes.readUInt16BE() & 0xffe0) === 0xffe0;
        case 'audio/wav': return starts('RIFF') && tag(8) === 'WAVE';
        case 'application/zip':
        case 'application/x-zip-compressed': return [0x504b0304,0x504b0506,0x504b0708].includes(bytes.readUInt32BE());
        default: return false;
    }
}
