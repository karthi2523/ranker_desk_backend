import express from 'express';
import cors from 'cors';
import helmet from 'helmet';

import 'dotenv/config';

import rateLimit from 'express-rate-limit';

const app = express();
if (process.env.TRUSTED_PROXIES) app.set('trust proxy', process.env.TRUSTED_PROXIES.split(',').map(ip => ip.trim()));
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

// Middleware
app.use(cors({
    origin: function (origin, callback) {
        // Allow requests with no origin (like mobile apps or curl requests)
        if (!origin) return callback(null, true);

        const origins = (process.env.CORS_ORIGINS || 'http://localhost:3000,http://127.0.0.1:3000,https://rankerdesk.com,https://www.rankerdesk.com').split(',').map(value => value.trim());
        if (origins.includes(origin)) return callback(null, true);
        callback(Object.assign(new Error('Origin denied'), { status: 403 }));
    },
    credentials: true,
    allowedHeaders: ['Content-Type', 'Authorization', 'ngrok-skip-browser-warning']
}));
app.use(generalLimiter);
app.use(helmet({ crossOriginResourcePolicy: false })); // Allow cross-origin images
app.use(express.json({ limit: '128kb' }));

import path from 'path';
import { validate } from './middleware/validate';
app.use('/storage/packages/thumbnails', express.static(path.join(process.env.STORAGE_ROOT || path.join(__dirname, '../storage'), 'packages/thumbnails')));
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
if (require.main === module) app.listen(PORT as number, process.env.HOST || '127.0.0.1', () => {
    console.log(`Server running on port ${PORT}`);
});
