/**
 * Run this script to insert sample materials into the database:
 *   npx ts-node scripts/insert-materials.ts
 */
import { PrismaClient } from '@prisma/client';
import * as dotenv from 'dotenv';

dotenv.config();

const prisma = new PrismaClient();

async function main() {
    console.log('🌱 Inserting materials...');

    const materials = [
        {
            title: 'UPSC Prelims Complete Guide 2025',
            description: 'Comprehensive study material covering all UPSC Prelims topics including History, Geography, Polity, Economy, and Current Affairs.',
            price: 499,
            filePath: 'secure/upsc-prelims-2025.pdf',
            demoPath: 'public/upsc-prelims-demo.pdf',
            isActive: true,
        },
        {
            title: 'SSC CGL Tier 1 & 2 Master Pack',
            description: 'Full preparation pack for SSC CGL with solved previous year papers, mock tests, and topic-wise notes.',
            price: 349,
            filePath: 'secure/ssc-cgl-master.pdf',
            demoPath: 'public/ssc-cgl-demo.pdf',
            isActive: true,
        },
        {
            title: 'Banking & Insurance Exam Bundle',
            description: 'All-in-one bundle for IBPS PO, SBI PO, RBI Grade B, and LIC AAO exams with quantitative aptitude and reasoning.',
            price: 299,
            filePath: 'secure/banking-bundle.pdf',
            demoPath: 'public/banking-demo.pdf',
            isActive: true,
        },
        {
            title: 'Railway RRB NTPC & Group D Pack',
            description: 'Complete preparation material for RRB NTPC and Group D exams with General Science, Math, and GK sections.',
            price: 199,
            filePath: 'secure/railway-pack.pdf',
            demoPath: 'public/railway-demo.pdf',
            isActive: true,
        },
        {
            title: 'State PSC Combined Prelims Pack',
            description: 'Covers all major State PSC exams — UPPSC, MPPSC, BPSC, RPSC — with state-specific GK and general studies.',
            price: 399,
            filePath: 'secure/state-psc-pack.pdf',
            demoPath: 'public/state-psc-demo.pdf',
            isActive: true,
        },
    ];

    for (const mat of materials) {
        const existing = await prisma.material.findFirst({ where: { title: mat.title } });
        if (existing) {
            console.log(`  ⏭  Already exists: ${mat.title}`);
        } else {
            await prisma.material.create({ data: mat });
            console.log(`  ✅ Created: ${mat.title}`);
        }
    }

    const total = await prisma.material.count({ where: { isActive: true } });
    console.log(`\n✅ Done! Total active materials in DB: ${total}`);
}

main()
    .catch((e) => {
        console.error('❌ Error:', e.message);
        process.exit(1);
    })
    .finally(async () => {
        await prisma.$disconnect();
    });
