import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import morgan from 'morgan';
import dotenv from 'dotenv';
import { PrismaClient } from '@prisma/client';
import prisma from './utils/prisma';
import rateLimit from 'express-rate-limit';

dotenv.config();

const app = express();
const PORT = process.env.PORT || 4000;

const isDev = process.env.NODE_ENV === 'development';

if (isDev) {
    console.log('[DEV] Rate limiting DISABLED — all requests pass through freely.');
}

// Rate limiting — skip entirely in development (no window accumulation, safe for hot reload)
const authLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 100,
    skip: () => isDev,
    message: { message: 'Too many authentication attempts, please try again later.' },
    standardHeaders: true,
    legacyHeaders: false,
});

const generalLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 500,
    skip: () => isDev,
    message: { message: 'Too many requests, please try again later.' },
    standardHeaders: true,
    legacyHeaders: false,
});

// Middleware
app.use(cors({
    origin: function (origin, callback) {
        // Allow requests with no origin (like mobile apps or curl requests)
        if (!origin) return callback(null, true);

        // Allow localhost, ngrok, and Vercel deployments
        if (
            origin.startsWith('http://localhost') ||
            origin.includes('ngrok-free.dev') ||
            origin.includes('vercel.app') ||
            origin.includes('rankerdesk.com') ||
            origin === 'http://16.16.195.102'
        ) {
            return callback(null, true);
        }

        callback(new Error('Not allowed by CORS'));
    },
    credentials: true,
    allowedHeaders: ['Content-Type', 'Authorization', 'ngrok-skip-browser-warning']
}));
app.use(generalLimiter);
app.use(helmet({ crossOriginResourcePolicy: false })); // Allow cross-origin images
app.use(morgan('dev'));
app.use(express.json());

import path from 'path';
app.use(
    '/storage',
    express.static(path.join(__dirname, '../storage'))
);

// Request logger for debugging
app.use((req, res, next) => {
    console.log(`[DEBUG] ${req.method} ${req.url}`);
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

app.get('/', (req, res) => {
    res.json({ message: 'All Government Alerts Backend Secure' });
});

app.use('/api/auth', authLimiter, authRoutes);
app.use('/api/materials', materialRoutes);
app.use('/api/packages', packageRoutes);
app.use('/api/orders', orderRoutes);
app.use('/api/notifications', notificationRoutes);
app.use('/api/payment', paymentRoutes);
app.use('/api/security', securityRoutes);

// Start Server
app.listen(PORT as number, '0.0.0.0', () => {
    console.log(`Server running on port ${PORT}`);
});
