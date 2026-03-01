import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

async function main() {
    console.log("Purging all orphaned active sessions...");
    const result = await prisma.session.updateMany({
        where: { isActive: true },
        data: { isActive: false }
    });
    console.log(`Successfully invalidated ${result.count} stranded sessions.`);
}

main()
    .then(async () => {
        await prisma.$disconnect()
    })
    .catch(async (e) => {
        console.error(e)
        await prisma.$disconnect()
        process.exit(1)
    })
