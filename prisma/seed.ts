import prisma from '../src/utils/prisma'
import bcrypt from 'bcryptjs'

async function main() {
    const passwordHash = await bcrypt.hash('password123', 10)

    // Create Admin
    const admin = await prisma.user.upsert({
        where: { email: 'admin@govAlerts.io' },
        update: {},
        create: {
<<<<<<< HEAD
            email: 'fwharish@gmail.com',
=======
            email: 'admin@govAlerts.io',
>>>>>>> a29548e5749e0ca338d3f7775b1a5a6c6f6919b7
            name: 'Admin User',
            passwordHash,
            role: 'ADMIN',
        },
    })

    // Create Normal User
    const user = await prisma.user.upsert({
        where: { email: 'user@example.com' },
        update: {},
        create: {
            email: 'user@example.com',
            name: 'Demo Student',
            passwordHash,
            role: 'USER',
        },
    })

    // Create Materials
    const mat1 = await prisma.material.upsert({
        where: { id: 'demo-material-1' },
        update: { isActive: true },
        create: {
            id: 'demo-material-1',
            title: 'UPSC Prelims Complete Guide 2025',
            description: 'Comprehensive study material covering all UPSC Prelims topics including History, Geography, Polity, Economy, and Current Affairs.',
            price: 499,
            filePath: 'secure/upsc-prelims-2025.pdf',
            demoPath: 'public/upsc-prelims-demo.pdf',
            isActive: true,
        },
    })

    const mat2 = await prisma.material.upsert({
        where: { id: 'demo-material-2' },
        update: { isActive: true },
        create: {
            id: 'demo-material-2',
            title: 'SSC CGL Tier 1 & 2 Master Pack',
            description: 'Full preparation pack for SSC CGL with solved previous year papers, mock tests, and topic-wise notes.',
            price: 349,
            filePath: 'secure/ssc-cgl-master.pdf',
            demoPath: 'public/ssc-cgl-demo.pdf',
            isActive: true,
        },
    })

    const mat3 = await prisma.material.upsert({
        where: { id: 'demo-material-3' },
        update: { isActive: true },
        create: {
            id: 'demo-material-3',
            title: 'Banking & Insurance Exam Bundle',
            description: 'All-in-one bundle for IBPS PO, SBI PO, RBI Grade B, and LIC AAO exams with quantitative aptitude and reasoning.',
            price: 299,
            filePath: 'secure/banking-bundle.pdf',
            demoPath: 'public/banking-demo.pdf',
            isActive: true,
        },
    })

    const mat4 = await prisma.material.upsert({
        where: { id: 'demo-material-4' },
        update: { isActive: true },
        create: {
            id: 'demo-material-4',
            title: 'Railway RRB NTPC & Group D Pack',
            description: 'Complete preparation material for RRB NTPC and Group D exams with General Science, Math, and GK sections.',
            price: 199,
            filePath: 'secure/railway-pack.pdf',
            demoPath: 'public/railway-demo.pdf',
            isActive: true,
        },
    })

    // Create a demo order for the user (idempotent check)
    const existingOrder = await prisma.order.findFirst({
        where: { userId: user.id, materialId: mat1.id }
    })
    if (!existingOrder) {
        await prisma.order.create({
            data: {
                userId: user.id,
                materialId: mat1.id,
                amount: 499,
                status: 'COMPLETED',
            },
        })
    }

    console.log('✅ Seed complete:', { admin: admin.email, user: user.email, materials: [mat1.title, mat2.title, mat3.title, mat4.title] })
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
