import { realpath, stat } from 'node:fs/promises';
import path from 'node:path';

const root = process.env.STORAGE_ROOT || path.join(__dirname, '../../storage');

export async function storedFile(folder: 'public' | 'secure' | 'packages/files', value: string) {
    const relative = value.replace(/^\/storage\//, '');
    if (!relative.startsWith(folder + '/')) return null;
    const name = relative.slice(folder.length + 1);
    if (!name || name === '.' || name === '..' || /[\\/:\x00]/.test(name)) return null;
    try {
        const directory = path.resolve(root, folder);
        const file = await realpath(path.join(directory, name));
        return path.dirname(file) === directory && (await stat(file)).isFile() ? file : null;
    } catch (error) {
        if (['ENOENT','ENOTDIR'].includes((error as NodeJS.ErrnoException).code || '')) return null;
        throw error;
    }
}
