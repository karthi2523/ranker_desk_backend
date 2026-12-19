import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import type { RequestHandler } from 'express';

const root = process.env.STORAGE_ROOT || path.resolve(__dirname, '../../storage');
const directory = path.join(root, 'packages/thumbnails');
const render = promisify(execFile);

export async function makeThumbnail(source: string, mode: 'pdf' | 'image') {
    const filename = randomUUID() + '.webp';
    await fs.mkdir(directory, { recursive: true });
    const target = path.join(directory, filename);
    try {
        await render(process.execPath, ['--max-old-space-size=384',
            path.resolve(__dirname, '../../scripts/render-thumbnail.mjs'), source, target, mode],
            { timeout: 20000, windowsHide: true, env: { SystemRoot: process.env.SystemRoot, PATH: process.env.PATH } });
        return '/storage/packages/thumbnails/' + filename;
    } catch {
        await fs.rm(target, { force: true });
        throw new Error('Thumbnail rendering failed');
    }
}

export async function discardThumbnail(url?: string | null) {
    if (!url || !/^\/storage\/packages\/thumbnails\/[a-zA-Z0-9_.-]+$/.test(url)) return;
    await fs.unlink(path.join(directory, path.basename(url))).catch(() => console.warn('Thumbnail cleanup failed'));
}

export const thumbnails: RequestHandler = async (req, res, next) => {
    const uploads = req.files as Record<string, Express.Multer.File[]> | undefined;
    if (!uploads) return next();
    const images = [...(uploads.thumbnail || []), ...(uploads.fileThumbnails || [])];
    const generated: string[] = [];
    res.once('finish', () => {
        if (res.statusCode >= 400) generated.forEach(url => void discardThumbnail(url));
        else images.forEach(file => void fs.unlink(file.path).catch(() => console.warn('Cover cleanup failed')));
    });
    const cover = async (image?: Express.Multer.File, document?: Express.Multer.File) => {
        if (!image && document?.mimetype !== 'application/pdf') return undefined;
        if (image && image.size > 10485760) throw new Error();
        const url = await makeThumbnail((image || document!).path, image ? 'image' : 'pdf');
        generated.push(url);
        return url;
    };
    try {
        res.locals.thumbnail = await cover(uploads.thumbnail?.[0], uploads.secureFile?.[0]);
        const metadata = JSON.parse(req.body.fileMetadata || '[]');
        const fileCovers = uploads.fileThumbnails || [];
        let cursor = 0;
        res.locals.fileCovers = [];
        for (const [i, file] of (uploads.files || []).entries()) {
            const custom = metadata[i]?.hasThumbnail === true;
            if (custom && !fileCovers[cursor]) throw new Error();
            res.locals.fileCovers.push(await cover(custom ? fileCovers[cursor++] : undefined, file));
        }
        if (cursor !== fileCovers.length) throw new Error();
    } catch {
        return res.status(422).json({ message: 'Cannot create thumbnail. Use a readable PDF or upload a valid JPG, PNG or WebP up to 10 MB.' });
    }
    next();
};
