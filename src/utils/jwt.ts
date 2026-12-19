import 'dotenv/config';
import jwt from 'jsonwebtoken';
import { createHash, createHmac, randomUUID } from 'node:crypto';

const secret = process.env.JWT_SECRET || '';
if (Buffer.byteLength(secret) < 32 || secret === 'super-secure-secret-key-change-in-prod') {
    throw new Error('Set a unique JWT_SECRET of at least 32 random bytes');
}

export interface TokenPayload { userId: string; role: string; sid: string }
export const generateDeviceFingerprint = randomUUID;
export const sessionHash = (sid: string) => createHash('sha256').update(sid).digest('hex');
export const otpDigest = (email: string, purpose: string, code: string) =>
    purpose + ':' + createHmac('sha256', secret).update(JSON.stringify([email, purpose, code])).digest('hex');

export function issueAccessToken(user: { id: string; role: string }) {
    const sid = randomUUID();
    const accessToken = jwt.sign({ userId: user.id, role: user.role, sid }, secret, { expiresIn: '15m' });
    return { accessToken, tokenHash: sessionHash(sid) };
}

export function verifyToken(token: string): TokenPayload | null {
    try {
        const data = jwt.verify(token, secret, { algorithms: ['HS256'] });
        if (typeof data !== 'string' && typeof data.sid === 'string' && typeof data.userId === 'string'
            && typeof data.role === 'string' && typeof data.exp === 'number') return data as TokenPayload;
    } catch { return null; }
    return null;
}
