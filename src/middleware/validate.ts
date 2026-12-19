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
    if (req.method === 'GET') {
        const { page, limit, sort, q } = req.query;
        if ([page, limit].some(n => n !== undefined && (typeof n !== 'string' || !/^[1-9]\d{0,5}$/.test(n))) ||
            Number(limit) > 100 || (sort !== undefined && sort !== 'asc' && sort !== 'desc') ||
            (q !== undefined && (typeof q !== 'string' || q.length > 120))) {
            return res.status(400).json({ message: 'Invalid list parameters' });
        }
    }
    if (!['POST', 'PATCH', 'PUT'].includes(req.method)) return next();
    const path = req.path.toLowerCase().replace(/\/$/, '');
    if (path === '/auth/logout' || path.endsWith('/revoke') || path.endsWith('/read') || path.endsWith('/toggle')) return next();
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
        body.eventType?.length > 128 || body.password?.length > 1024 || body.currentPassword?.length > 1024) return invalid();
    if (body.email !== undefined && (body.email.length > 254 || !/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(body.email))) return invalid();
    if (body.code !== undefined && !/^\d{6}$/.test(body.code)) return invalid();
    const password = path === '/auth/register' ? body.password : body.newPassword;
    if (password !== undefined && (password.length < 6 || Buffer.byteLength(password) > 72)) return invalid();
    if (path === '/orders' || path.startsWith('/payment/')) {
        if (!!body.materialId === !!body.packageId) return invalid();
        if (path === '/payment/verify' && (!/^order_[a-zA-Z0-9]+$/.test(body.razorpay_order_id) ||
            !/^pay_[a-zA-Z0-9]+$/.test(body.razorpay_payment_id))) return invalid();
    }
    next();
};

export const validateProduct: RequestHandler = (req, res, next) => {
    if (req.files) {
        const uploads = Object.values(req.files).flat() as Express.Multer.File[];
        res.once('finish', () => {
            if (res.statusCode >= 400) {
                for (const file of uploads) fs.unlink(file.path).catch(() => console.error('Upload cleanup failed'));
            }
        });
    }
    for (const key of ['tags', 'filesToDelete', 'fileMetadata']) {
        if (req.body?.[key] === undefined) continue;
        try {
            const values = JSON.parse(req.body[key]);
            if (!Array.isArray(values) || values.some(v => key === 'fileMetadata'
                ? !v || typeof v.originalFilename !== 'string' || (v.displayName != null && typeof v.displayName !== 'string')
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
