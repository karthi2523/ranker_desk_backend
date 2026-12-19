import prisma from '../src/utils/prisma';
import bcrypt from 'bcryptjs';

async function main() {
    const email = process.env.ADMIN_EMAIL;
    const password = process.env.ADMIN_PASSWORD;
    if (!email || !password || password.length < 14 || Buffer.byteLength(password) > 72) {
        throw new Error('Provide ADMIN_EMAIL and a unique ADMIN_PASSWORD (14 characters minimum, 72 bytes maximum)');
    }
    await prisma.user.create({ data: {
        email, passwordHash: await bcrypt.hash(password, 12), isVerified: true, role: 'ADMIN'
    } });
}
main().catch(() => {
    console.error('Admin creation failed. Check credentials, database and whether the account already exists.');
    process.exitCode = 1;
}).finally(() => prisma.$disconnect());
