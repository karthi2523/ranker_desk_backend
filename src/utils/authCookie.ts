import type { Request, Response } from 'express';

export const AUTH_COOKIE_NAME = 'token';
export const AUTH_COOKIE_MAX_AGE_MS = 15 * 60 * 1000;

export function isHttpsProductionRequest(req: Request): boolean {
    return process.env.NODE_ENV === 'production' || req.secure === true;
}

export function setAuthCookie(req: Request, res: Response, token: string): void {
    res.cookie(AUTH_COOKIE_NAME, token, {
        httpOnly: true,
        sameSite: 'lax',
        secure: isHttpsProductionRequest(req),
        path: '/',
        maxAge: AUTH_COOKIE_MAX_AGE_MS,
    });
}

export function clearAuthCookie(req: Request, res: Response): void {
    res.clearCookie(AUTH_COOKIE_NAME, {
        httpOnly: true,
        sameSite: 'lax',
        secure: isHttpsProductionRequest(req),
        path: '/',
    });
}

export function readAuthCookie(req: Request): string | null {
    const header = req.headers.cookie;
    if (!header) return null;
    for (const part of header.split(';')) {
        const index = part.indexOf('=');
        if (index === -1) continue;
        const name = part.slice(0, index).trim();
        if (name !== AUTH_COOKIE_NAME) continue;
        const rawValue = part.slice(index + 1).trim();
        if (!rawValue) return null;
        try {
            return decodeURIComponent(rawValue);
        } catch {
            return rawValue;
        }
    }
    return null;
}
