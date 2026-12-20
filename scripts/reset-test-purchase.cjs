'use strict';

require('dotenv/config');
const { PrismaClient } = require('@prisma/client');
const { PrismaPg } = require('@prisma/adapter-pg');
const { Pool } = require('pg');

const ORDER_ID_PATTERN = /^[a-zA-Z0-9_-]{4,63}$/;
const ALLOWED_FLAGS = new Set(['--all', '--dry-run', '--confirm-reset-all']);

function assertDevelopmentEnvironment(env = process.env) {
    const nodeEnv = (env.NODE_ENV || '').trim().toLowerCase();
    if (nodeEnv === 'production') {
        throw new Error('Refusing to run reset-test-purchase when NODE_ENV=production.');
    }

    const cashfreeEnv = (env.CASHFREE_ENV || '').trim().toUpperCase();
    if (cashfreeEnv === 'PRODUCTION') {
        throw new Error('Refusing to run reset-test-purchase when CASHFREE_ENV=PRODUCTION.');
    }

    const databaseUrl = env.DATABASE_URL;
    if (!databaseUrl) {
        throw new Error('DATABASE_URL is not set.');
    }

    let parsed;
    try {
        parsed = new URL(databaseUrl);
    } catch {
        throw new Error('DATABASE_URL is not a valid URL.');
    }

    const allowedHosts = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);
    if (!allowedHosts.has(parsed.hostname.toLowerCase())) {
        throw new Error(
            `Refusing to run reset-test-purchase against non-local database host "${parsed.hostname}".`
        );
    }
}

function parseArgs(argv) {
    const flags = new Set();
    const positional = [];

    for (const arg of argv) {
        if (arg.startsWith('--')) {
            if (!ALLOWED_FLAGS.has(arg)) {
                throw new Error(`Unknown flag: "${arg}". Allowed flags: --all, --dry-run, --confirm-reset-all`);
            }
            flags.add(arg);
        } else {
            positional.push(arg.trim());
        }
    }

    const all = flags.has('--all');
    const dryRun = flags.has('--dry-run');
    const confirmResetAll = flags.has('--confirm-reset-all');

    if (all && positional.length > 0) {
        throw new Error('Do not pass a merchantOrderId when using --all.');
    }
    if (!all && positional.length === 0) {
        throw new Error('Usage: npm run reset-test-purchase -- <merchantOrderId> [--dry-run] | --all [--dry-run] --confirm-reset-all');
    }
    if (!all && positional.length > 1) {
        throw new Error('Provide only one merchantOrderId at a time.');
    }
    if (all && !dryRun && !confirmResetAll) {
        throw new Error('Refusing to run --all without --confirm-reset-all.');
    }

    const merchantOrderId = all ? null : positional[0];
    if (merchantOrderId && !ORDER_ID_PATTERN.test(merchantOrderId)) {
        throw new Error(`Invalid merchantOrderId format: "${merchantOrderId}"`);
    }

    return { all, dryRun, confirmResetAll, merchantOrderId };
}

function expectedNotificationMatchers(order) {
    const itemTitle = order.material?.title || order.package?.title || null;
    if (!itemTitle) return [];
    return [
        {
            title: 'Payment Successful!',
            message: `You have successfully unlocked: ${itemTitle}. Access it in your vault.`,
        },
        {
            title: 'Purchase Successful!',
            message: `You have successfully purchased: ${itemTitle}. You can now access it in your vault.`,
        },
    ];
}

async function findMatchingNotificationIds(tx, orders) {
    const matchedIds = new Set();

    for (const order of orders) {
        const matchers = expectedNotificationMatchers(order);
        // Prefer the exact completion event. Legacy rows have no event key.
        const eventKey = 'order:' + order.id + ':COMPLETED';

        const windowEnd = new Date(new Date(order.updatedAt).getTime() + 60 * 1000);
        const candidates = await tx.notification.findMany({
            where: {
                userId: order.userId,
                type: 'SUCCESS',
                OR: [{ eventKey }, ...matchers.map(m => ({ ...m, eventKey: null }))],
                createdAt: {
                    gte: order.createdAt,
                    lte: windowEnd,
                },
            },
            orderBy: { createdAt: 'desc' },
            select: { id: true, eventKey: true },
        });

        // Pick the newest unmatched notification for this order so unrelated purchases are never removed
        const picked = candidates.find(note => note.eventKey === eventKey) ?? candidates.find(note => !matchedIds.has(note.id));
        if (picked) matchedIds.add(picked.id);
    }

    return Array.from(matchedIds);
}

async function resetTestPurchases(prisma, options) {
    const { all, dryRun, confirmResetAll, merchantOrderId } = options;

    if (all && !dryRun && !confirmResetAll) {
        throw new Error('Refusing to run --all without --confirm-reset-all.');
    }

    return prisma.$transaction(async (tx) => {
        const where = all ? {} : { merchantOrderId };
        const orders = await tx.order.findMany({
            where,
            include: {
                material: { select: { id: true, title: true } },
                package: { select: { id: true, title: true } },
            },
        });

        if (!all && orders.length === 0) {
            return { found: false, dryRun, mode: 'single', merchantOrderId };
        }

        const notificationIds = await findMatchingNotificationIds(tx, orders);
        const completedCount = orders.filter((order) => order.status === 'COMPLETED').length;

        if (dryRun) {
            return {
                found: true,
                dryRun: true,
                mode: all ? 'all' : 'single',
                ...(all ? {} : { merchantOrderId }),
                counts: {
                    ordersToDelete: orders.length,
                    accessGrantsToRevoke: completedCount,
                    notificationsToDelete: notificationIds.length,
                    invoicesToDelete: 0,
                },
                notes: {
                    access: 'Derived from Order.status = COMPLETED (no separate access table).',
                    invoices: 'Email-only via sendInvoiceEmail (no Invoice table in schema).',
                    preserved: 'User, Material, Package, PackageFile, and stored files will not be modified or deleted.',
                    ...(all && !confirmResetAll
                        ? { nextStep: 'Re-run with --all --confirm-reset-all to apply this deletion.' }
                        : {}),
                },
            };
        }

        let notificationsDeleted = 0;
        if (notificationIds.length > 0) {
            const deletedNotes = await tx.notification.deleteMany({
                where: { id: { in: notificationIds } },
            });
            notificationsDeleted = deletedNotes.count;
        }

        let ordersDeleted = 0;
        if (orders.length > 0) {
            const orderIds = orders.map((order) => order.id);
            const deletedOrders = await tx.order.deleteMany({
                where: { id: { in: orderIds } },
            });
            ordersDeleted = deletedOrders.count;
        }

        return {
            found: true,
            dryRun: false,
            mode: all ? 'all' : 'single',
            ...(all ? {} : { merchantOrderId }),
            counts: {
                ordersDeleted,
                accessGrantsRevoked: completedCount,
                notificationsDeleted,
                invoicesDeleted: 0,
            },
            notes: {
                access: 'Derived from Order.status = COMPLETED (no separate access table).',
                invoices: 'Email-only via sendInvoiceEmail (no Invoice table in schema).',
                preserved: 'User, Material, Package, PackageFile, and stored files were not modified or deleted.',
            },
        };
    });
}

async function main() {
    assertDevelopmentEnvironment();
    const options = parseArgs(process.argv.slice(2));

    const pool = new Pool({ connectionString: process.env.DATABASE_URL });
    const adapter = new PrismaPg(pool);
    const prisma = new PrismaClient({ adapter });

    try {
        const result = await resetTestPurchases(prisma, options);
        if (!result.found) {
            console.log(`No order found for merchantOrderId: ${options.merchantOrderId}`);
            process.exitCode = 1;
            return;
        }

        console.log(result.dryRun ? 'Dry run (no records deleted):' : 'Test purchase reset complete:');
        console.log(JSON.stringify(result, null, 2));
    } finally {
        await prisma.$disconnect();
        await pool.end();
    }
}

if (require.main === module) {
    main().catch((err) => {
        console.error(`reset-test-purchase failed: ${err instanceof Error ? err.message : String(err)}`);
        process.exit(1);
    });
}

module.exports = {
    assertDevelopmentEnvironment,
    parseArgs,
    resetTestPurchases,
};
