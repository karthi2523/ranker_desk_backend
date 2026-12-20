import { Pool } from 'pg';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import dotenv from 'dotenv';

dotenv.config();

const connectionString = process.env.DATABASE_URL;
if (!connectionString) throw new Error('DATABASE_URL is required');

const parsedPoolMax = Number(process.env.PG_POOL_MAX);
const pool = new Pool({
    connectionString,
    max: Number.isInteger(parsedPoolMax) && parsedPoolMax > 0 ? parsedPoolMax : 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
});

// Neon serverless PostgreSQL may close idle connections during scale-to-zero.
pool.on('error', (err) => {
    console.error('[PostgreSQL] Idle pool client error:', err.message);
});

const adapter = new PrismaPg(pool);
const prisma = new PrismaClient({ adapter });

export default prisma;
