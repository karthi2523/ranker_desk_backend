import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import morgan from 'morgan';
import dotenv from 'dotenv';
import { PrismaClient } from '@prisma/client';
import prisma from './utils/prisma';
<<<<<<< HEAD
import rateLimit from 'express-rate-limit';
=======
>>>>>>> a29548e5749e0ca338d3f7775b1a5a6c6f6919b7

dotenv.config();

const app = express();
<<<<<<< HEAD

const authLimiter = rateLimit({
    windowMs: 15 * 60 * 1000, // 15 minutes
    max: 100, // Limit each IP to 100 requests per windowMs (increased from 20)
    message: { message: 'Too many authentication attempts, please try again later.' },
    standardHeaders: true,
    legacyHeaders: false,
});
=======
>>>>>>> a29548e5749e0ca338d3f7775b1a5a6c6f6919b7
// const prisma = new PrismaClient(); // Removed local instantiation

const PORT = process.env.PORT || 4000;

<<<<<<< HEAD
const generalLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 100,
    message: { message: 'Too many requests, please try again later.' },
    standardHeaders: true,
    legacyHeaders: false,
});

=======
>>>>>>> a29548e5749e0ca338d3f7775b1a5a6c6f6919b7
// Middleware
app.use(cors({
    origin: 'http://localhost:3000',
    credentials: true
}));
<<<<<<< HEAD
app.use(generalLimiter);
=======
>>>>>>> a29548e5749e0ca338d3f7775b1a5a6c6f6919b7
app.use(helmet());
app.use(morgan('dev'));
app.use(express.json());

<<<<<<< HEAD
// Request logger for debugging
app.use((req, res, next) => {
    console.log(`[DEBUG] ${req.method} ${req.url}`);
    next();
});

=======
>>>>>>> a29548e5749e0ca338d3f7775b1a5a6c6f6919b7
// Routes
import authRoutes from './routes/authRoutes';
import materialRoutes from './routes/materialRoutes';
import orderRoutes from './routes/orderRoutes';
import packageRoutes from './routes/packageRoutes';
import notificationRoutes from './routes/notificationRoutes';

app.get('/', (req, res) => {
    res.json({ message: 'All Government Alerts Backend Secure' });
});

<<<<<<< HEAD
app.use('/api/auth', authLimiter, authRoutes);
=======
app.use('/api/auth', authRoutes);
>>>>>>> a29548e5749e0ca338d3f7775b1a5a6c6f6919b7
app.use('/api/materials', materialRoutes);
app.use('/api/packages', packageRoutes);
app.use('/api/orders', orderRoutes);
app.use('/api/notifications', notificationRoutes);

// Start Server
app.listen(PORT, () => {
    console.log(`Server running on port ${PORT}`);
});
