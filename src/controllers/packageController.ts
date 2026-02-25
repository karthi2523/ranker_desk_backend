import { Request, Response } from 'express';
import prisma from '../utils/prisma';
import { AuthRequest } from '../middleware/auth';
import { broadcastNotification } from './notificationController';

export const listPackages = async (req: Request, res: Response) => {
    try {
        const packages = await prisma.package.findMany({
            where: { isActive: true },
            select: {
                id: true,
                title: true,
                description: true,
                price: true,
                createdAt: true,
            },
        });
        res.json(packages);
    } catch (error) {
        console.error("Error fetching packages:", error);
        res.status(500).json({ message: 'Server error' });
    }
};

export const createPackage = async (req: AuthRequest, res: Response) => {
    try {
        const { title, description, price, materialIds } = req.body;

        if (!title || !price || !materialIds || !Array.isArray(materialIds) || materialIds.length === 0) {
            return res.status(400).json({ message: 'Title, price, and at least one material ID are required' });
        }

        // Validate that all materials exist and are active
        const materials = await prisma.material.findMany({
            where: {
                id: { in: materialIds },
                isActive: true
            }
        });

        if (materials.length !== materialIds.length) {
            return res.status(400).json({ message: 'One or more selected materials are invalid or inactive' });
        }

        const newPackage = await prisma.package.create({
            data: {
                title,
                description,
                price: parseFloat(price),
                packageMaterials: {
                    create: materialIds.map(id => ({ materialId: id }))
                }
            },
            include: {
                packageMaterials: {
                    include: {
                        material: {
                            select: { id: true, title: true }
                        }
                    }
                }
            }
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
        res.status(500).json({ message: 'Server error' });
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
<<<<<<< HEAD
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
=======
>>>>>>> a29548e5749e0ca338d3f7775b1a5a6c6f6919b7
