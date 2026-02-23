import { Request, Response } from 'express';
import { PrismaClient } from '@prisma/client';
import prisma from '../utils/prisma';
import fs from 'fs';
import path from 'path';
import { AuthRequest } from '../middleware/auth';
import { broadcastNotification } from './notificationController';

// const prisma = new PrismaClient(); // Removed local instantiation

const STORAGE_ROOT = path.join(__dirname, '../../storage');

export const listMaterials = async (req: Request, res: Response) => {
    try {
        const materials = await prisma.material.findMany({
            where: { isActive: true },
            select: {
                id: true,
                title: true,
                description: true,
                price: true,
                demoPath: true,
                createdAt: true,
            },
        });
        res.json(materials);
    } catch (error) {
        res.status(500).json({ message: 'Server error' });
    }
};

export const getMaterial = async (req: AuthRequest, res: Response) => {
    try {
        const { id } = req.params as { id: string };
        const userId = req.user?.userId;

        if (!userId) {
            return res.status(401).json({ message: 'Unauthorized' });
        }

        const material = await prisma.material.findUnique({ where: { id } });
        if (!material) return res.status(404).json({ message: 'Material not found' });

        // Check ownership of the material directly, or via any package that contains it
        const order = await prisma.order.findFirst({
            where: {
                userId,
                status: 'COMPLETED',
                OR: [
                    { materialId: id },
                    {
                        package: {
                            packageMaterials: {
                                some: {
                                    materialId: id
                                }
                            }
                        }
                    }
                ]
            }
        });

        const hasAccess = !!order || req.user?.role === 'ADMIN';

        // Check if file physically exists
        const fileExists = fs.existsSync(path.join(STORAGE_ROOT, material.filePath));

        res.json({
            ...material,
            filePath: undefined, // Hide secure path
            hasAccess,
            fileExists
        });
    } catch (error) {
        res.status(500).json({ message: 'Server error' });
    }
};

export const streamMaterial = async (req: AuthRequest, res: Response) => {
    try {
        const { id } = req.params as { id: string };
        const userId = req.user?.userId;

        if (!userId) {
            return res.status(401).json({ message: 'Unauthorized' });
        }

        // 1. Validate Material
        const material = await prisma.material.findUnique({ where: { id } });
        if (!material) return res.status(404).json({ message: 'Material not found' });

        // 2. Validate Access (Ownership or Admin)
        if (req.user?.role !== 'ADMIN') {
            const order = await prisma.order.findFirst({
                where: {
                    userId,
                    status: 'COMPLETED',
                    OR: [
                        { materialId: id },
                        {
                            package: {
                                packageMaterials: {
                                    some: {
                                        materialId: id
                                    }
                                }
                            }
                        }
                    ]
                }
            });
            if (!order) return res.status(403).json({ message: 'Access denied: Material not purchased' });
        }

        // 3. Serve File (Range Requests for PDF Viewer)
        const filePath = path.join(STORAGE_ROOT, material.filePath);

        if (!fs.existsSync(filePath)) {
            return res.status(404).json({ message: 'File resource missing' });
        }

        const stat = fs.statSync(filePath);
        const fileSize = stat.size;
        const range = req.headers.range;

        if (range) {
            const parts = range.replace(/bytes=/, "").split("-");
            const start = parseInt(parts[0], 10);
            const end = parts[1] ? parseInt(parts[1], 10) : fileSize - 1;
            const chunksize = (end - start) + 1;
            const file = fs.createReadStream(filePath, { start, end });
            const head = {
                'Content-Range': `bytes ${start}-${end}/${fileSize}`,
                'Accept-Ranges': 'bytes',
                'Content-Length': chunksize,
                'Content-Type': 'application/pdf',
            };
            res.writeHead(206, head);
            file.pipe(res);
        } else {
            const head = {
                'Content-Length': fileSize,
                'Content-Type': 'application/pdf',
            };
            res.writeHead(200, head);
            fs.createReadStream(filePath).pipe(res);
        }

    } catch (error) {
        console.error(error);
        res.status(500).json({ message: 'Stream error' });
    }
};

// Admin: Upload Material
export const createMaterial = async (req: AuthRequest, res: Response) => {
    try {
        const { title, price, description } = req.body;
        const files = req.files as { [fieldname: string]: Express.Multer.File[] };

        if (!files || !files.secureFile || !files.secureFile[0]) {
            return res.status(400).json({ message: 'Secure file is required' });
        }

        const secureFile = files.secureFile[0];
        const demoFile = files.demoFile ? files.demoFile[0] : null;

        const material = await prisma.material.create({
            data: {
                title,
                price: parseFloat(price),
                description,
                filePath: `secure/${secureFile.filename}`, // Relative path in storage
                demoPath: demoFile ? `public/${demoFile.filename}` : null
            }
        });

        // Broadcast Notification
        await broadcastNotification(
            'New Study Material!',
            `Breaking: ${title} is now available in the store. Secure your future now!`,
            'SUCCESS'
        );

        res.status(201).json(material);
    } catch (error) {
        console.error(error);
        res.status(500).json({ message: 'Server error' });
    }
}

export const getDemo = async (req: Request, res: Response) => {
    try {
        const { id } = req.params as { id: string };

        const material = await prisma.material.findUnique({ where: { id } });
        if (!material || !material.demoPath) {
            return res.status(404).json({ message: 'Demo not available' });
        }

        const filePath = path.join(STORAGE_ROOT, material.demoPath);

        if (!fs.existsSync(filePath)) {
            return res.status(404).json({ message: 'Demo file missing' });
        }

        const stat = fs.statSync(filePath);
        res.writeHead(200, {
            'Content-Type': 'application/pdf',
            'Content-Length': stat.size,
            'Content-Disposition': `inline; filename="demo_${material.title.replace(/\s+/g, '_')}.pdf"`
        });

        fs.createReadStream(filePath).pipe(res);
    } catch (error) {
        console.error(error);
        res.status(500).json({ message: 'Server error' });
    }
}
