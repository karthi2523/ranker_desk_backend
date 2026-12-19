import { discardThumbnail } from '../middleware/thumbnails';
import { listOptions, titleFilter } from '../utils/list';
import { handleKnownError } from '../middleware/errors';
import { Request, Response } from 'express';
import prisma from '../utils/prisma';
import fs from 'fs';
import path from 'path';
import { AuthRequest } from '../middleware/auth';
import { broadcastNotification } from './notificationController';

const STORAGE_ROOT = process.env.STORAGE_ROOT || path.join(__dirname, '../../storage');

export const listMaterials = async (req: Request, res: Response) => {
    try {
        const materials = await prisma.material.findMany({
            ...listOptions(req),
            where: { isActive: true, ...titleFilter(req) },
            select: {
                id: true,
                title: true,
                description: true,
                price: true,
                demoPath: true,
                thumbnail: true,
                createdAt: true,
            },
        });
        res.json(materials);
    } catch (error) {
        if (handleKnownError(error, res)) return;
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
                materialId: id
            }
        });

        const hasAccess = !!order || req.user?.role === 'ADMIN';

        if (!material.isActive && !hasAccess) return res.status(404).json({ message: 'Material not found' });
        // Check if file physically exists
        const fileExists = fs.existsSync(path.join(STORAGE_ROOT, material.filePath));

        res.json({
            ...material,
            filePath: undefined, // Hide secure path
            hasAccess,
            fileExists
        });
    } catch (error) {
        if (handleKnownError(error, res)) return;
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

        // 2. Validate Access (Ownership or Admin) & get order for watermark
        let order: { id: string } | null = null;

        if (req.user?.role !== 'ADMIN') {
            order = await prisma.order.findFirst({
                where: {
                    userId,
                    status: 'COMPLETED',
                    materialId: id
                },
                select: { id: true }
            });
            if (!order) return res.status(403).json({ message: 'Access denied: Material not purchased' });
        }

        // 3. Load the PDF file
        const filePath = path.join(STORAGE_ROOT, material.filePath);

        if (!fs.existsSync(filePath)) {
            return res.status(404).json({ message: 'File resource missing' });
        }

        // 4. Apply Premium Brand Watermark using pdf-lib
        const { PDFDocument, rgb, degrees } = await import('pdf-lib');

        // Fetch user email for identity watermark
        const user = await prisma.user.findUnique({
            where: { id: userId },
            select: { email: true }
        });

        const emailStamp = (user?.email ?? 'unknown').toUpperCase();
        const brandStamp = 'allgovernmentalerts';

        const existingPdfBytes = await fs.promises.readFile(filePath);
        const pdfDoc = await PDFDocument.load(existingPdfBytes);
        const pages = pdfDoc.getPages();

        for (const page of pages) {
            const { width, height } = page.getSize();

            // Tile watermark in a 3-column × 5-row grid across the entire page
            const cols = 3;
            const rows = 5;
            const cellW = width / cols;
            const cellH = height / rows;

            for (let row = 0; row < rows; row++) {
                for (let col = 0; col < cols; col++) {
                    const x = col * cellW + cellW * 0.1;
                    const y = row * cellH + cellH * 0.35;

                    // Line 1: user email
                    page.drawText(emailStamp, {
                        x,
                        y: y + 14,
                        size: 9,
                        color: rgb(0.5, 0.5, 0.5),
                        opacity: 0.18,
                        rotate: degrees(35),
                    });

                    // Line 2: brand name below email
                    page.drawText(brandStamp, {
                        x: x + 4,
                        y,
                        size: 8,
                        color: rgb(0.5, 0.5, 0.5),
                        opacity: 0.18,
                        rotate: degrees(35),
                    });
                }
            }
        }

        // 5. Serialize to bytes (in-memory, never saved to disk)
        const watermarkedPdfBytes = await pdfDoc.save();
        const buffer = Buffer.from(watermarkedPdfBytes);

        // 6. Stream the watermarked PDF (range support)
        const range = req.headers.range;

        if (range) {
            const fileSize = buffer.length;
            const ranges = req.range(fileSize);
            if (!ranges || typeof ranges === 'number' || ranges.type !== 'bytes' || ranges.length !== 1) {
                return res.status(416).set('Content-Range', 'bytes */' + fileSize).end();
            }
            const { start, end } = ranges[0];
            const chunkSize = end - start + 1;

            res.writeHead(206, {
                'Content-Range': `bytes ${start}-${end}/${fileSize}`,
                'Accept-Ranges': 'bytes',
                'Content-Length': chunkSize,
                'Content-Type': 'application/pdf',
                'Content-Disposition': 'inline',
            });
            res.end(buffer.slice(start, end + 1));
        } else {
            res.writeHead(200, {
                'Content-Length': buffer.length,
                'Content-Type': 'application/pdf',
                'Content-Disposition': 'inline',
            });
            res.end(buffer);
        }

    } catch (error) {
        if (handleKnownError(error, res)) return;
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
                price: Number(price),
                description,
                thumbnail: res.locals.thumbnail,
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
        if (handleKnownError(error, res)) return;
        res.status(500).json({ message: 'Server error' });
    }
}

export const getDemo = async (req: Request, res: Response) => {
    try {
        const { id } = req.params as { id: string };

        const material = await prisma.material.findUnique({ where: { id } });
        if (!material?.isActive || !material.demoPath) {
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

        fs.createReadStream(filePath).on('error', () => res.destroy()).pipe(res);
    } catch (error) {
        if (handleKnownError(error, res)) return;
        res.status(500).json({ message: 'Server error' });
    }
}
export const deleteMaterial = async (req: AuthRequest, res: Response) => {
    try {
        const { id } = req.params as { id: string };
        const material = await prisma.material.findUnique({ where: { id } });
        if (!material) return res.status(404).json({ message: 'Asset not found in inventory' });

        // Note: In production, we might want to archive instead or delete files from storage
        await prisma.material.delete({ where: { id } });
        await discardThumbnail(material.thumbnail);
        res.json({ message: 'Asset purged from inventory successfully' });
    } catch (error) {
        if (handleKnownError(error, res)) return;
        res.status(500).json({ message: 'Server error during purge' });
    }
}

export const updateMaterial = async (req: AuthRequest, res: Response) => {
    try {
        const { id } = req.params as { id: string };
        const { title, price, description } = req.body as { title: string, price: string, description: string };

        const previous = res.locals.thumbnail && await prisma.material.findUnique({ where: { id }, select: { thumbnail: true } });
        const material = await prisma.material.update({
            where: { id },
            data: {
                title,
                thumbnail: res.locals.thumbnail,
                price: price === undefined ? undefined : Number(price),
                description
            }
        });

        if (previous) await discardThumbnail(previous.thumbnail);
        res.json(material);
    } catch (error) {
        if (handleKnownError(error, res)) return;
        res.status(500).json({ message: 'Failed to update asset' });
    }
}

// Admin: List ALL materials (active + inactive)
export const adminListMaterials = async (req: AuthRequest, res: Response) => {
    try {
        const materials = await prisma.material.findMany({
            ...listOptions(req),
            where: titleFilter(req),
            select: {
                id: true,
                title: true,
                description: true,
                price: true,
                demoPath: true,
                thumbnail: true,
                isActive: true,
                createdAt: true,
            },
        });
        res.json(materials);
    } catch (error) {
        if (handleKnownError(error, res)) return;
        res.status(500).json({ message: 'Server error' });
    }
};

// Admin: Toggle material active/inactive status
export const toggleMaterialStatus = async (req: AuthRequest, res: Response) => {
    try {
        const { id } = req.params as { id: string };

        const material = await prisma.material.findUnique({ where: { id } });
        if (!material) return res.status(404).json({ message: 'Material not found' });

        const updated = await prisma.material.update({
            where: { id },
            data: { isActive: !material.isActive },
        });

        res.json({
            message: `Material is now ${updated.isActive ? 'active' : 'inactive'}`,
            isActive: updated.isActive,
        });
    } catch (error) {
        if (handleKnownError(error, res)) return;
        res.status(500).json({ message: 'Failed to toggle material status' });
    }
};
