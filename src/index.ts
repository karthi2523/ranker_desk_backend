import express from 'express';
import { createHash } from 'node:crypto';
import { readAuthCookie } from './utils/authCookie';
import cors from 'cors';
import helmet from 'helmet';

import 'dotenv/config';

import { rateLimit } from 'express-rate-limit';

const app = express();
const isManagedHost = Boolean(process.env.RENDER || process.env.NORTHFLANK || process.env.NF_JOB_NAME);
if (process.env.TRUSTED_PROXIES) {
    app.set('trust proxy', process.env.TRUSTED_PROXIES.split(',').map(ip => ip.trim()));
} else if (isManagedHost || process.env.TRUST_PROXY === '1') {
    app.set('trust proxy', 1);
}
const PORT = process.env.PORT || 4000;

const authLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 15,
    skipSuccessfulRequests: true,
    message: { message: 'Too many authentication attempts, please try again later.' },
    standardHeaders: true,
    legacyHeaders: false,
});

const generalLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 500,
    message: { message: 'Too many requests, please try again later.' },
    standardHeaders: true,
    legacyHeaders: false,
});

function normalizeOrigin(value: string): string | null {
    try {
        const parsed = new URL(value.trim());
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
        return parsed.origin;
    } catch {
        return null;
    }
}

function getAllowedOrigins(): Set<string> {
    const allowed = new Set<string>([
        'https://rankerdesk.com',
        'https://www.rankerdesk.com',
    ]);
    if (process.env.NODE_ENV !== 'production') {
        allowed.add('http://localhost:3000');
        allowed.add('http://127.0.0.1:3000');
    }
    const configured = [
        process.env.FRONTEND_URL,
        ...(process.env.CORS_ORIGIN || '').split(','),
        ...(process.env.CORS_ORIGINS || '').split(','),
    ];
    for (const entry of configured) {
        if (!entry?.trim()) continue;
        const normalized = normalizeOrigin(entry);
        if (normalized) allowed.add(normalized);
    }
    return allowed;
}

// Middleware
app.use(cors({
    origin: function (origin, callback) {
        // Allow requests with no origin (like mobile apps, curl, or server-to-server requests)
        if (!origin) return callback(null, true);

        const normalized = normalizeOrigin(origin);
        if (normalized && getAllowedOrigins().has(normalized)) {
            return callback(null, normalized);
        }
        callback(Object.assign(new Error('Origin denied'), { status: 403 }));
    },
    credentials: true,
    allowedHeaders: ['Content-Type', 'Authorization', 'ngrok-skip-browser-warning']
}));
app.use(generalLimiter);
app.use(helmet({ crossOriginResourcePolicy: false })); // Allow cross-origin images

import { handleCashfreeWebhook } from './controllers/paymentController';
app.post(
    '/api/payment/webhook',
    (_req, res, next) => {
        res.set('Cache-Control', 'private, no-store');
        next();
    },
    express.raw({ type: 'application/json', limit: '256kb' }),
    handleCashfreeWebhook
);

app.use(express.json({ limit: '128kb' }));

import path from 'path';
import { validate } from './middleware/validate';
app.use('/storage/packages/thumbnails', express.static(path.join(process.env.STORAGE_ROOT || path.join(__dirname, '../storage'), 'packages/thumbnails')));
app.use('/api', (req, res, next) => {
    // CORS already rejected untrusted origins. Require browser origin evidence for cookie writes.
    if (!['GET','HEAD','OPTIONS'].includes(req.method) && readAuthCookie(req) &&
        !req.headers.authorization?.startsWith('Bearer ') && !req.headers.origin) {
        return res.status(403).json({ message: 'Origin required' });
    }
    next();
});
app.use('/api', validate);
app.use('/api', (_req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    next();
});

// Routes
import authRoutes from './routes/authRoutes';
import materialRoutes from './routes/materialRoutes';
import orderRoutes from './routes/orderRoutes';
import packageRoutes from './routes/packageRoutes';
import notificationRoutes from './routes/notificationRoutes';
import paymentRoutes from './routes/paymentRoutes';
import securityRoutes from './routes/securityRoutes';

app.get('/', (_req, res) => {
    res.json({ message: 'Ranker Desk API' });
});

app.use(['/api/auth/login','/api/auth/verify-otp','/api/auth/verify-login-2fa','/api/auth/complete-password-change'], authLimiter);
app.use(['/api/auth/register','/api/auth/resend-otp','/api/auth/request-password-change'], rateLimit({
    windowMs: 900000, limit: 10, message: { message: 'Too many code requests' }
}));
const accountLimiter = rateLimit({
    windowMs: 15 * 60 * 1000, limit: 10, skipSuccessfulRequests: true,
    keyGenerator: req => createHash('sha256').update(req.body.email.toLowerCase()).digest('hex'),
    message: { message: 'Too many authentication attempts. Try again later.' }
});
app.post(['/api/auth/login','/api/auth/verify-otp','/api/auth/verify-login-2fa'], accountLimiter);
app.use('/api/auth', authRoutes);
app.use('/api/materials', materialRoutes);
app.use('/api/packages', packageRoutes);
app.use('/api/orders', orderRoutes);
app.use('/api/notifications', notificationRoutes);
app.use('/api/payment', paymentRoutes);
app.use('/api/security', securityRoutes);

app.use((_req, res) => res.status(404).json({ message: 'Not found' }));
app.use(((err, _req, res, next) => {
    if (res.headersSent) return next(err);
    const status = err.code === 'LIMIT_FILE_SIZE' ? 413 : err.name === 'MulterError' ? 400 :
        [400, 403, 413, 415].includes(err.status) ? err.status : 500;
    res.status(status).json({ message: status === 500 ? 'Server error' : 'Request rejected' });
}) as express.ErrorRequestHandler);

export default app;
import { getCashfreeConfigStatus } from './utils/cashfree';
const HOST = process.env.HOST || (isManagedHost || process.env.NODE_ENV === 'production' ? '0.0.0.0' : '127.0.0.1');
if (require.main === module) app.listen(PORT as number, HOST, () => {
    console.log(`Server running on ${HOST}:${PORT}`);
    const cfStatus = getCashfreeConfigStatus();
    if (cfStatus.ok) {
        console.log(`[Cashfree] Ready (${cfStatus.config.envName}, apiVersion=${cfStatus.config.apiVersion || 'sdk-default'})`);
    }
});
