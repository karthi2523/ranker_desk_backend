import { Request, Response } from 'express';
import prisma from '../utils/prisma';
import { AuthRequest } from '../middleware/auth';
import { broadcastNotification } from './notificationController';
import path from 'path';
import fs from 'fs';

export const listPackages = async (req: Request, res: Response) => {
    try {
        const packages = await prisma.package.findMany({
            where: { isActive: true, visibility: { in: ['PUBLIC', 'PRIVATE'] } },
            select: {
                id: true,
                title: true,
                description: true,
                price: true,
                category: true,
                thumbnail: true,
                tags: true,
                visibility: true,
                createdAt: true,
            },
            orderBy: { createdAt: 'desc' }
        });
        res.json(packages);
    } catch (error) {
        console.error("Error fetching packages:", error);
        res.status(500).json({ message: 'Server error' });
    }
};

export const createPackage = async (req: AuthRequest, res: Response) => {
    const filesUploaded = req.files as { [fieldname: string]: Express.Multer.File[] };
    const thumbnailFile = filesUploaded?.thumbnail?.[0];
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

        const thumbnailPath = thumbnailFile ? `/storage/packages/thumbnails/${thumbnailFile.filename}` : null;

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

            const packageFileRecords = packageFilesUploaded.map(file => {
                const meta = parsedFileMetadata.find(m => m.originalFilename === file.originalname) || {};
                return {
                    packageId: pkg.id,
                    displayName: meta.displayName || file.originalname,
                    originalFilename: file.originalname,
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

        await broadcastNotification(
            'New Complete Package!',
            `Check out the new package: ${title} in the store!`,
            'SUCCESS'
        );

        res.status(201).json(newPackage);
    } catch (error) {
        console.error("Error creating package:", error);

        if (thumbnailFile) {
            fs.unlink(thumbnailFile.path, () => {});
        }
        packageFilesUploaded.forEach(file => {
            fs.unlink(file.path, () => {});
        });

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

        res.json({
            ...pkg,
            files: pkg.packageFiles, // map packageFiles to files for response
            hasAccess,
        });

    } catch (error) {
        console.error("Error fetching package:", error);
        res.status(500).json({ message: 'Server error' });
    }
};

export const updatePackage = async (req: AuthRequest, res: Response) => {
    const filesUploaded = req.files as { [fieldname: string]: Express.Multer.File[] };
    const thumbnailFile = filesUploaded?.thumbnail?.[0];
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

        let thumbnailPath = existingPackage.thumbnail;
        if (thumbnailFile) {
            thumbnailPath = `/storage/packages/thumbnails/${thumbnailFile.filename}`;
            if (existingPackage.thumbnail) {
                const oldThumbPath = path.join(__dirname, '../../', existingPackage.thumbnail);
                if (fs.existsSync(oldThumbPath)) fs.unlinkSync(oldThumbPath);
            }
        }

        const updatedPackage = await prisma.$transaction(async (tx) => {
            const pkg = await tx.package.update({
                where: { id },
                data: {
                    title: title || existingPackage.title,
                    description: description !== undefined ? description : existingPackage.description,
                    price: price ? parseFloat(price) : existingPackage.price,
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

                // Delete physical files
                for (const oldFile of filesToRemove) {
                    if (oldFile.filePath) {
                        const oldFilePath = path.join(__dirname, '../../', oldFile.filePath);
                        if (fs.existsSync(oldFilePath) && fs.statSync(oldFilePath).isFile()) {
                            fs.unlinkSync(oldFilePath);
                        }
                    }
                }

                // Delete DB records
                await tx.packageFile.deleteMany({
                    where: { id: { in: parsedFilesToDelete }, packageId: id }
                });
            }

            // Handle new file additions
            if (packageFilesUploaded.length > 0) {
                let parsedFileMetadata: any[] = [];
                if (fileMetadata) parsedFileMetadata = typeof fileMetadata === 'string' ? JSON.parse(fileMetadata) : fileMetadata;

                const packageFileRecords = packageFilesUploaded.map(file => {
                    const meta = parsedFileMetadata.find(m => m.originalFilename === file.originalname) || {};
                    return {
                        packageId: pkg.id,
                        displayName: meta.displayName || file.originalname,
                        originalFilename: file.originalname,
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

        res.json(updatedPackage);
    } catch (error) {
        console.error("Error updating package:", error);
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

        if (pkg.thumbnail) {
            const thumbPath = path.join(__dirname, '../../', pkg.thumbnail);
            if (fs.existsSync(thumbPath)) fs.unlinkSync(thumbPath);
        }

        for (const file of pkg.packageFiles) {
            if (file.filePath) {
                const filePath = path.join(__dirname, '../../', file.filePath);
                if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
                    fs.unlinkSync(filePath);
                }
            }
        }

        res.json({ message: 'Package purged from registry successfully' });
    } catch (error: any) {
        console.error(error);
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

        const STORAGE_ROOT = path.join(__dirname, '../../storage');
        const relativePath = packageFile.filePath.replace(/^\/storage\//, '');
        const filePath = path.join(STORAGE_ROOT, relativePath);

        if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
            return res.status(404).json({ message: 'File resource missing or invalid' });
        }

        const stat = fs.statSync(filePath);
        const range = req.headers.range;

        if (range) {
            const parts = range.replace(/bytes=/, '').split('-');
            const start = parseInt(parts[0], 10);
            const end = parts[1] ? parseInt(parts[1], 10) : stat.size - 1;
            const chunkSize = end - start + 1;

            res.writeHead(206, {
                'Content-Range': `bytes ${start}-${end}/${stat.size}`,
                'Accept-Ranges': 'bytes',
                'Content-Length': chunkSize,
                'Content-Type': packageFile.mimeType,
            });
            const stream = fs.createReadStream(filePath, { start, end });
            stream.pipe(res);
        } else {
            res.writeHead(200, {
                'Content-Length': stat.size,
                'Content-Type': packageFile.mimeType,
            });
            fs.createReadStream(filePath).pipe(res);
        }

    } catch (error) {
        console.error(error);
        res.status(500).json({ message: 'Stream error' });
    }
};
