import type { Request } from 'express';

export function listOptions(req: Request, fallback?: number) {
    const { page, limit, sort } = req.query;
    const take = page || limit ? Number(limit || 25) : fallback;
    return {
        take,
        skip: take ? (Number(page || 1) - 1) * take : undefined,
        orderBy: [{ createdAt: sort === 'asc' ? 'asc' as const : 'desc' as const }, { id: 'asc' as const }]
    };
}

export function titleFilter(req: Request) {
    return typeof req.query.q === 'string' && req.query.q.trim()
        ? { title: { contains: req.query.q.trim(), mode: 'insensitive' as const } }
        : {};
}
