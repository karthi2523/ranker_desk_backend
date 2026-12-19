export const firstFileCover = {
    where: { thumbnail: { not: null } },
    orderBy: [{ sortOrder: 'asc' as const }, { id: 'asc' as const }],
    take: 1,
    select: { thumbnail: true }
};

export function withPackageCover<T extends { thumbnail: string | null; packageFiles: { thumbnail: string | null }[] }>(
    { packageFiles, ...pkg }: T
) {
    return { ...pkg, thumbnail: pkg.thumbnail ?? packageFiles[0]?.thumbnail ?? null };
}
