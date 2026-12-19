import { firstFileCover, withPackageCover } from '../utils/packageCover';
import { listOptions, titleFilter } from '../utils/list';
import { handleKnownError } from '../middleware/errors';
import { Response } from 'express';
import prisma from '../utils/prisma';
import { AuthRequest } from '../middleware/auth';
import { broadcastNotification } from './notificationController';
import path from 'path';
import fs from 'fs';

export const listPackages = async (req: AuthRequest, res: Response) => {
    try {
        const packages = await prisma.package.findMany({
            ...listOptions(req),
            where: req.user?.role === 'ADMIN' ? titleFilter(req) : { ...titleFilter(req), isActive: true, visibility: 'PUBLIC' },
            select: {
                id: true,
                title: true,
                description: true,
                price: true,
                category: true,
                thumbnail: true,
                packageFiles: firstFileCover,
                tags: true,
                visibility: true,
                createdAt: true,
            },
        });
        res.json(packages.map(withPackageCover));
    } catch (error) {
        if (handleKnownError(error, res)) return;
        res.status(500).json({ message: 'Server error' });
    }
};

export const createPackage = async (req: AuthRequest, res: Response) => {
    const filesUploaded = req.files as { [fieldname: string]: Express.Multer.File[] };
    const packageFilesUploaded = filesUploaded?.files || [];

    try {
        const { title, description, price, category, tags, visibility, fileMetadata } = req.body;

        if (!title || !price) {
            return res.status(400).json({ message: 'Title and price are required' });
        }

        if (packageFilesUploaded.length === 0) {
            return res.status(400).json({ message: 'At least one file must be uploaded' });
        }

        let parsedTags: string[] = [];
        if (tags) parsedTags = typeof tags === 'string' ? JSON.parse(tags) : tags;

        let parsedFileMetadata: any[] = [];
        if (fileMetadata) parsedFileMetadata = typeof fileMetadata === 'string' ? JSON.parse(fileMetadata) : fileMetadata;

        const thumbnailPath = res.locals.thumbnail;

        const newPackage = await prisma.$transaction(async (tx) => {
            const pkg = await tx.package.create({
                data: {
                    title,
                    description,
                    price: parseFloat(price),
                    category: category || null,
                    thumbnail: thumbnailPath,
                    tags: parsedTags,
                    visibility: visibility || 'PUBLIC',
                }
            });

            const packageFileRecords = packageFilesUploaded.map((file, index) => {
                const meta = parsedFileMetadata[index] || {};
                return {
                    packageId: pkg.id,
                    displayName: meta.displayName || file.originalname,
                    originalFilename: file.originalname,
                    thumbnail: res.locals.fileCovers[index],
                    storedFilename: file.filename,
                    mimeType: file.mimetype,
                    fileSize: file.size,
                    filePath: `/storage/packages/files/${file.filename}`,
                    sortOrder: meta.sortOrder || 0,
                };
            });

            await tx.packageFile.createMany({
                data: packageFileRecords
            });

            return tx.package.findUnique({
                where: { id: pkg.id },
                include: { packageFiles: true }
            });
        });

        if (!visibility || visibility === 'PUBLIC') await broadcastNotification(
            'New Complete Package!',
            `Check out the new package: ${title} in the store!`,
            'SUCCESS'
        );

        res.status(201).json(newPackage);
    } catch (error) {
        if (handleKnownError(error, res)) return;
        res.status(500).json({ message: 'Server error during package creation. Changes rolled back.' });
    }
};

export const getPackage = async (req: AuthRequest, res: Response) => {
    try {
        const { id } = req.params as { id: string };
        const userId = req.user?.userId;

        if (!userId) {
            return res.status(401).json({ message: 'Unauthorized' });
        }

        const pkg = await prisma.package.findUnique({
            where: { id },
            include: {
                packageFiles: {
                    orderBy: { sortOrder: 'asc' },
                    select: {
                        id: true,
                        displayName: true,
                        thumbnail: true,
                        mimeType: true,
                        fileSize: true,
                        sortOrder: true
                    }
                }
            }
        });

        if (!pkg) return res.status(404).json({ message: 'Package not found' });

        const order = await prisma.order.findFirst({
            where: { userId, packageId: id, status: 'COMPLETED' },
        });

        const hasAccess = !!order || req.user?.role === 'ADMIN';

        if (!hasAccess && (!pkg.isActive || pkg.visibility !== 'PUBLIC')) {
            return res.status(404).json({ message: 'Package not found' });
        }
        res.json({
            ...pkg,
            files: pkg.packageFiles, // map packageFiles to files for response
            hasAccess,
        });

    } catch (error) {
        if (handleKnownError(error, res)) return;
        res.status(500).json({ message: 'Server error' });
    }
};

export const updatePackage = async (req: AuthRequest, res: Response) => {
    const filesUploaded = req.files as { [fieldname: string]: Express.Multer.File[] };
    const packageFilesUploaded = filesUploaded?.files || [];

    try {
        const { id } = req.params as { id: string };
        const { title, description, price, category, tags, visibility, fileMetadata, filesToDelete } = req.body;

        const existingPackage = await prisma.package.findUnique({
            where: { id },
            include: { packageFiles: true }
        });

        if (!existingPackage) {
            return res.status(404).json({ message: 'Package not found' });
        }

        let parsedTags = existingPackage.tags;
        if (tags) parsedTags = typeof tags === 'string' ? JSON.parse(tags) : tags;

        const retired: (string | null)[] = [];
        let thumbnailPath = existingPackage.thumbnail;
        if (res.locals.thumbnail) {
            thumbnailPath = res.locals.thumbnail;
            if (existingPackage.thumbnail) retired.push(existingPackage.thumbnail);
        }

        const updatedPackage = await prisma.$transaction(async (tx) => {
            const pkg = await tx.package.update({
                where: { id },
                data: {
                    title: title || existingPackage.title,
                    description: description !== undefined ? description : existingPackage.description,
                    price: price !== undefined ? Number(price) : existingPackage.price,
                    category: category !== undefined ? category : existingPackage.category,
                    visibility: visibility || existingPackage.visibility,
                    tags: parsedTags,
                    thumbnail: thumbnailPath,
                }
            });

            // Handle file deletions
            let parsedFilesToDelete: string[] = [];
            if (filesToDelete) {
                parsedFilesToDelete = typeof filesToDelete === 'string' ? JSON.parse(filesToDelete) : filesToDelete;
            }

            if (parsedFilesToDelete.length > 0) {
                const filesToRemove = await tx.packageFile.findMany({
                    where: { id: { in: parsedFilesToDelete }, packageId: id }
                });

                retired.push(...filesToRemove.flatMap(file => [file.filePath, file.thumbnail]));

                // Delete DB records
                await tx.packageFile.deleteMany({
                    where: { id: { in: parsedFilesToDelete }, packageId: id }
                });
            }

            // Handle new file additions
            if (packageFilesUploaded.length > 0) {
                let parsedFileMetadata: any[] = [];
                if (fileMetadata) parsedFileMetadata = typeof fileMetadata === 'string' ? JSON.parse(fileMetadata) : fileMetadata;

                const packageFileRecords = packageFilesUploaded.map((file, index) => {
                    const meta = parsedFileMetadata[index] || {};
                    return {
                        packageId: pkg.id,
                        displayName: meta.displayName || file.originalname,
                        originalFilename: file.originalname,
                        thumbnail: res.locals.fileCovers[index],
                        storedFilename: file.filename,
                        mimeType: file.mimetype,
                        fileSize: file.size,
                        filePath: `/storage/packages/files/${file.filename}`,
                        sortOrder: meta.sortOrder || 0,
                    };
                });

                await tx.packageFile.createMany({
                    data: packageFileRecords
                });
            }

            return tx.package.findUnique({
                where: { id },
                include: { packageFiles: true }
            });
        });

        await removeRetiredFiles(retired);
        res.json(updatedPackage);
    } catch (error) {
        if (handleKnownError(error, res)) return;
        res.status(500).json({ message: 'Failed to update package details' });
    }
};

export const deletePackage = async (req: AuthRequest, res: Response) => {
    try {
        const { id } = req.params as { id: string };
        const pkg = await prisma.package.findUnique({ 
            where: { id },
            include: { packageFiles: true }
        });
        
        if (!pkg) return res.status(404).json({ message: 'Package not found in registry' });

        await prisma.package.delete({ where: { id } });

        await removeRetiredFiles([pkg.thumbnail, ...pkg.packageFiles.flatMap(file => [file.filePath, file.thumbnail])]);
        res.json({ message: 'Package purged from registry successfully' });
    } catch (error) {
        if (handleKnownError(error, res)) return;
        res.status(500).json({ message: 'Server error during package purge' });
    }
};

export const streamPackageFile = async (req: AuthRequest, res: Response) => {
    try {
        const { fileId } = req.params as { fileId: string };
        const userId = req.user?.userId;

        if (!userId) {
            return res.status(401).json({ message: 'Unauthorized' });
        }

        const packageFile = await prisma.packageFile.findUnique({
            where: { id: fileId },
            include: { package: true }
        });

        if (!packageFile) return res.status(404).json({ message: 'File not found' });

        const order = await prisma.order.findFirst({
            where: { userId, packageId: packageFile.packageId, status: 'COMPLETED' },
        });

        if (!order && req.user?.role !== 'ADMIN') {
            return res.status(403).json({ message: 'Access denied: Package not purchased' });
        }

        if (!packageFile.filePath) {
            return res.status(404).json({ message: 'File resource missing (empty path)' });
        }

        const STORAGE_ROOT = process.env.STORAGE_ROOT || path.join(__dirname, '../../storage');
        const relativePath = packageFile.filePath.replace(/^\/storage\//, '');
        const filePath = path.join(STORAGE_ROOT, relativePath);

        if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
            return res.status(404).json({ message: 'File resource missing or invalid' });
        }

        const stat = fs.statSync(filePath);
        const range = req.headers.range;

        if (range) {
            const ranges = req.range(stat.size);
            if (!ranges || typeof ranges === 'number' || ranges.type !== 'bytes' || ranges.length !== 1) {
                return res.status(416).set('Content-Range', 'bytes */' + stat.size).end();
            }
            const { start, end } = ranges[0];
            const chunkSize = end - start + 1;

            res.writeHead(206, {
                'Content-Range': `bytes ${start}-${end}/${stat.size}`,
                'Accept-Ranges': 'bytes',
                'Content-Length': chunkSize,
                'Content-Type': packageFile.mimeType,
            });
            const stream = fs.createReadStream(filePath, { start, end });
            stream.on('error', () => res.destroy()).pipe(res);
        } else {
            res.writeHead(200, {
                'Content-Length': stat.size,
                'Content-Type': packageFile.mimeType,
            });
            fs.createReadStream(filePath).on('error', () => res.destroy()).pipe(res);
        }

    } catch (error) {
        if (handleKnownError(error, res)) return;
        res.status(500).json({ message: 'Stream error' });
    }
};

async function removeRetiredFiles(files: (string | null)[]) {
    const root = process.env.STORAGE_ROOT || path.join(__dirname, '../../storage');
    for (const file of files) {
        if (!file || !/^\/storage\/packages\/(files|thumbnails)\/[a-zA-Z0-9_.-]+$/.test(file)) continue;
        try {
            await fs.promises.unlink(path.join(root, file.slice('/storage/'.length)));
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.error('Package file cleanup failed');
        }
    }
}
