import { Request, Response } from 'express';
import prisma from '../utils/prisma';
import { AuthRequest } from '../middleware/auth';
import { broadcastNotification } from './notificationController';
import path from 'path';

export const listPackages = async (req: Request, res: Response) => {
    try {
        const packages = await prisma.package.findMany({
            where: { isActive: true, visibility: { in: ['PUBLIC', 'PRIVATE'] } }, // Example, adjust if needed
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
                packageFiles: {
                    select: { id: true, displayName: true, mimeType: true }
                }
            },
        });
        res.json(packages);
    } catch (error) {
        console.error("Error fetching packages:", error);
        res.status(500).json({ message: 'Server error' });
    }
};

import fs from 'fs';

export const createPackage = async (req: AuthRequest, res: Response) => {
    const filesUploaded = req.files as { [fieldname: string]: Express.Multer.File[] };
    const thumbnailFile = filesUploaded?.thumbnail?.[0];
    const packageFilesUploaded = filesUploaded?.files || [];

    try {
        const { title, description, price, category, tags, visibility, materialIds, fileMetadata } = req.body;

        if (!title || !price) {
            return res.status(400).json({ message: 'Title and price are required' });
        }

        // Parse JSON arrays if sent as strings (from FormData)
        let parsedMaterialIds: string[] = [];
        if (materialIds) parsedMaterialIds = typeof materialIds === 'string' ? JSON.parse(materialIds) : materialIds;

        let parsedFileMetadata: any[] = [];
        if (fileMetadata) parsedFileMetadata = typeof fileMetadata === 'string' ? JSON.parse(fileMetadata) : fileMetadata;

        const thumbnailPath = thumbnailFile ? `/storage/public/${thumbnailFile.filename}` : null;

        // Prisma Transaction
        const newPackage = await prisma.$transaction(async (tx) => {
            // 1. Create Package
            const pkg = await tx.package.create({
                data: {
                    title,
                    description,
                    price: parseFloat(price),
                    category: category || null,
                    thumbnail: thumbnailPath,
                    tags: tags ? (typeof tags === 'string' ? JSON.parse(tags) : tags) : [],
                    visibility: visibility || 'PUBLIC',
                    packageMaterials: {
                        create: parsedMaterialIds.map(id => ({ materialId: id }))
                    }
                }
            });

            // 2. Create PackageFiles
            if (packageFilesUploaded.length > 0) {
                const packageFileRecords = packageFilesUploaded.map(file => {
                    // Match file by original name to get its metadata from frontend
                    const meta = parsedFileMetadata.find(m => m.originalFilename === file.originalname) || {};
                    return {
                        packageId: pkg.id,
                        displayName: meta.displayName || file.originalname,
                        originalFilename: file.originalname,
                        mimeType: file.mimetype,
                        fileSize: file.size,
                        storagePath: `/storage/packages/${file.filename}`,
                        sortOrder: meta.sortOrder || 0,
                        uploadedBy: req.user?.userId
                    };
                });

                await tx.packageFile.createMany({
                    data: packageFileRecords
                });
            }

            return tx.package.findUnique({
                where: { id: pkg.id },
                include: { packageFiles: true, packageMaterials: { include: { material: true } } }
            });
        });

        // Broadcast Notification
        await broadcastNotification(
            'New Complete Package!',
            `Check out the new package: ${title} in the store!`,
            'SUCCESS'
        );

        res.status(201).json(newPackage);
    } catch (error) {
        console.error("Error creating package:", error);

        // Rollback Cleanup: delete physically uploaded files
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
                    orderBy: { sortOrder: 'asc' }
                },
                packageMaterials: {
                    include: {
                        material: {
                            select: {
                                id: true,
                                title: true,
                                description: true,
                                price: true,
                                demoPath: true,
                                // Secure path is intentionally excluded here to prevent leaks
                            }
                        }
                    }
                }
            }
        });

        if (!pkg) return res.status(404).json({ message: 'Package not found' });

        // Check access
        const order = await prisma.order.findFirst({
            where: { userId, packageId: id, status: 'COMPLETED' },
        });

        const hasAccess = !!order || req.user?.role === 'ADMIN';

        res.json({
            ...pkg,
            hasAccess,
        });

    } catch (error) {
        console.error("Error fetching package:", error);
        res.status(500).json({ message: 'Server error' });
    }
};
export const deletePackage = async (req: AuthRequest, res: Response) => {
    try {
        const { id } = req.params as { id: string };
        const pkg = await prisma.package.findUnique({ where: { id } });
        if (!pkg) return res.status(404).json({ message: 'Package not found in registry' });

        await prisma.package.delete({ where: { id } });
        res.json({ message: 'Package purged from registry successfully' });
    } catch (error: any) {
        console.error(error);
        res.status(500).json({ message: 'Server error during package purge' });
    }
}

export const updatePackage = async (req: AuthRequest, res: Response) => {
    try {
        const { id } = req.params as { id: string };
        const { title, description, price } = req.body as { title: string, description: string, price: string };

        const pkg = await prisma.package.update({
            where: { id },
            data: {
                title,
                description,
                price: parseFloat(price)
            }
        });

        res.json(pkg);
    } catch (error: any) {
        console.error(error);
        res.status(500).json({ message: 'Failed to update package details' });
    }
}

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

        // Check if user has access to this package
        const order = await prisma.order.findFirst({
            where: { userId, packageId: packageFile.packageId, status: 'COMPLETED' },
        });

        if (!order && req.user?.role !== 'ADMIN') {
            return res.status(403).json({ message: 'Access denied: Package not purchased' });
        }

        const STORAGE_ROOT = path.join(__dirname, '../../storage');
        // The storagePath starts with `/storage/packages/`, so we need to correctly map it
        // e.g. `/storage/packages/files-uuid.pdf` -> `../../storage/packages/files-uuid.pdf`
        const relativePath = packageFile.storagePath.replace(/^\/storage\//, '');
        const filePath = path.join(STORAGE_ROOT, relativePath);

        if (!fs.existsSync(filePath)) {
            return res.status(404).json({ message: 'File resource missing' });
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
