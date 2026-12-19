import type { Response } from 'express';

export function handleKnownError(error: unknown, res: Response) {
    const code = (error as { code?: string })?.code;
    if (res.headersSent) {
        res.destroy();
    } else if (error instanceof Error && error.message === 'Email delivery failed') {
        res.status(503).json({ message: 'Email delivery unavailable. Request another code later.' });
    } else if (code === 'P2002' || code === 'P2003') {
        res.status(409).json({ message: 'Conflicting or referenced record' });
    } else if (code === 'P2025') {
        res.status(404).json({ message: 'Record not found' });
    } else if (error instanceof SyntaxError) {
        res.status(400).json({ message: 'Malformed data' });
    } else {
        console.error('Request failed', error instanceof Error ? error.name : 'Unknown error');
        return false;
    }
    return true;
}
