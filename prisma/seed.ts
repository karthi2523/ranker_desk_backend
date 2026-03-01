import prisma from '../src/utils/prisma'
import bcrypt from 'bcryptjs'

async function main() {
    const admins = [
        { email: 'karthikarthi28525@gmail.com', name: 'Karthi', password: 'Karthi@1718' },
        { email: 'akanandcs75@gmail.com', name: 'Akanand', password: 'password123' },
        { email: 'chandrasekhargollaprolu@gmail.com', name: 'Chandrasekhar', password: 'material@123' },
    ]

    for (const admin of admins) {
        const passwordHash = await bcrypt.hash(admin.password, 10)
        await prisma.user.upsert({
            where: { email: admin.email },
            update: { passwordHash, role: 'ADMIN', isVerified: true },
            create: {
                email: admin.email,
                name: admin.name,
                passwordHash,
                role: 'ADMIN',
                isVerified: true,
            },
        })
        console.log(`✅ Admin seeded: ${admin.email}`)
    }

    console.log('🎉 Seed complete!')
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
