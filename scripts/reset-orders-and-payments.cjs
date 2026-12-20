'use strict';

require('dotenv/config');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { PrismaClient } = require('@prisma/client');
const { PrismaPg } = require('@prisma/adapter-pg');
const { Pool } = require('pg');

const CONFIRM_PHRASE = 'RESET_ALL_ORDERS';
const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

const PAYMENT_NOTIFICATION_TITLES = [
    'Payment Successful!',
    'Purchase Successful!',
    'Payment failed',
    'Payment cancelled',
    'Payment expired',
    'Payment refunded',
    'New sale',
];

function parseDatabaseTarget(databaseUrl) {
    if (!databaseUrl) throw new Error('DATABASE_URL is not set.');
    let parsed;
    try {
        parsed = new URL(databaseUrl);
    } catch {
        throw new Error('DATABASE_URL is not a valid URL.');
    }
    const dbName = parsed.pathname.replace(/^\/+/, '') || '(default)';
    return {
        host: parsed.hostname,
        port: parsed.port || '5432',
        dbName,
        isLocal: LOCAL_HOSTS.has(parsed.hostname.toLowerCase()),
    };
}

function parseArgs(argv) {
    let execute = false;
    let confirmPhrase = '';
    let allowNonLocal = false;
    let confirmDb = '';

    for (const arg of argv) {
        if (arg === '--dry-run') {
            execute = false;
        } else if (arg === '--allow-nonlocal') {
            allowNonLocal = true;
        } else if (arg.startsWith('--confirm=')) {
            confirmPhrase = arg.slice('--confirm='.length).trim();
            execute = true;
        } else if (arg.startsWith('--confirm-db=')) {
            confirmDb = arg.slice('--confirm-db='.length).trim();
        } else {
            throw new Error(
                `Unknown argument: "${arg}". Allowed: --dry-run, --confirm=${CONFIRM_PHRASE}, --allow-nonlocal, --confirm-db=<name>`
            );
        }
    }

    if (execute && confirmPhrase !== CONFIRM_PHRASE) {
        throw new Error(
            `Invalid confirmation phrase. Pass --confirm=${CONFIRM_PHRASE} to execute deletion, or omit it for dry-run.`
        );
    }

    return { dryRun: !execute, confirmPhrase, allowNonLocal, confirmDb };
}

function findPgDumpBinary() {
    const onPath = spawnSync(process.platform === 'win32' ? 'where' : 'which', ['pg_dump'], {
        encoding: 'utf8',
    });
    if (onPath.status === 0 && onPath.stdout.trim()) {
        return onPath.stdout.trim().split(/\r?\n/)[0].trim();
    }

    if (process.platform === 'win32') {
        const pgRoot = 'C:\\Program Files\\PostgreSQL';
        if (fs.existsSync(pgRoot)) {
            for (const version of fs.readdirSync(pgRoot).sort().reverse()) {
                const candidate = path.join(pgRoot, version, 'bin', 'pg_dump.exe');
                if (fs.existsSync(candidate)) return candidate;
            }
        }
    }

    return null;
}

function createBackup(databaseUrl, dbName) {
    const pgDump = findPgDumpBinary();
    if (!pgDump) {
        throw new Error('pg_dump was not found. Install PostgreSQL client tools before running a destructive reset.');
    }

    const backupDir = path.join(process.cwd(), 'backups');
    fs.mkdirSync(backupDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const safeDb = dbName.replace(/[^a-zA-Z0-9_-]/g, '_');
    const backupFile = path.join(backupDir, `${safeDb}-before-order-reset-${stamp}.dump`);

    // Strip Prisma-only query params like ?schema=public so libpq/pg_dump accepts the URI cleanly
    const dumpUrl = new URL(databaseUrl);
    dumpUrl.searchParams.delete('schema');

    const res = spawnSync(pgDump, ['--format=custom', '--file', backupFile, dumpUrl.toString()], {
        encoding: 'utf8',
    });

    if (res.status !== 0) {
        if (fs.existsSync(backupFile)) fs.rmSync(backupFile, { force: true });
        throw new Error(`pg_dump failed (exit ${res.status}): ${(res.stderr || '').trim()}`);
    }

    const stats = fs.statSync(backupFile);
    if (!stats.size) {
        fs.rmSync(backupFile, { force: true });
        throw new Error('pg_dump produced an empty backup file. Aborting reset.');
    }

    return { backupFile, bytes: stats.size };
}

function buildPaymentNotificationWhere(orderIds) {
    const orConditions = [
        { category: { in: ['PAYMENT', 'SALE'] } },
        { eventKey: { startsWith: 'order:' } },
        { eventKey: { startsWith: 'sale:' } },
        { actionUrl: { in: ['/dashboard/orders', '/dashboard/sales', '/dashboard/vault'] } },
        { title: { in: PAYMENT_NOTIFICATION_TITLES } },
    ];
    if (orderIds.length > 0) {
        orConditions.push({ referenceId: { in: orderIds } });
    }
    return { OR: orConditions };
}

async function collectPreview(tx) {
    const orders = await tx.order.findMany({
        select: { id: true, provider: true, status: true, amount: true },
    });
    const orderIds = orders.map((o) => o.id);

    const byProviderStatus = {};
    let completedCount = 0;
    for (const order of orders) {
        const key = `${order.provider}:${order.status}`;
        byProviderStatus[key] = (byProviderStatus[key] || 0) + 1;
        if (order.status === 'COMPLETED') completedCount++;
    }

    const paymentNotifWhere = buildPaymentNotificationWhere(orderIds);
    const paymentNotifications = await tx.notification.count({ where: paymentNotifWhere });
    const totalNotifications = await tx.notification.count();

    const [users, materials, packages, packageFiles] = await Promise.all([
        tx.user.count(),
        tx.material.count(),
        tx.package.count(),
        tx.packageFile.count(),
    ]);

    return {
        orderIds,
        paymentNotifWhere,
        affected: {
            ordersToDelete: orders.length,
            ordersByProviderStatus: byProviderStatus,
            accessGrantsToRevoke: completedCount,
            paymentNotificationsToDelete: paymentNotifications,
            invoicesToDelete: 0,
        },
        preserved: {
            users,
            materials,
            packages,
            packageFiles,
            unrelatedNotifications: Math.max(0, totalNotifications - paymentNotifications),
        },
    };
}

async function executeReset(prisma, options, databaseUrl, target) {
    // 1. Always show exact target & counts BEFORE touching anything
    const preview = await prisma.$transaction((tx) => collectPreview(tx));

    console.log('Target database:', {
        host: target.host,
        port: target.port,
        database: target.dbName,
        isLocal: target.isLocal,
    });
    console.log('Affected records preview:');
    console.log(JSON.stringify(preview.affected, null, 2));
    console.log('Preserved records (will NOT be deleted):');
    console.log(JSON.stringify(preview.preserved, null, 2));

    if (options.dryRun) {
        console.log('\nDRY RUN COMPLETE — no backup created and no records deleted.');
        console.log(
            `To execute this reset, run:\n  npm run reset-orders-and-payments -- --confirm=${CONFIRM_PHRASE}` +
                (target.isLocal ? '' : ` --allow-nonlocal --confirm-db=${target.dbName}`)
        );
        return { dryRun: true, preview };
    }

    // 2. Enforce extra safety confirmation for non-local databases
    if (!target.isLocal) {
        if (!options.allowNonLocal || options.confirmDb !== target.dbName) {
            throw new Error(
                `Refusing to reset non-local database "${target.dbName}" on "${target.host}". Pass --allow-nonlocal --confirm-db=${target.dbName}.`
            );
        }
    }

    // 3. Create verified pg_dump backup BEFORE opening the deletion transaction
    const backup = createBackup(databaseUrl, target.dbName);
    console.log(`\nBackup created and verified: ${backup.backupFile} (${backup.bytes} bytes)`);

    // 4. Delete all payment notifications and orders atomically in ONE transaction
    const summary = await prisma.$transaction(async (tx) => {
        const currentPreview = await collectPreview(tx);

        const deletedNotifications = await tx.notification.deleteMany({
            where: currentPreview.paymentNotifWhere,
        });
        const deletedOrders = await tx.order.deleteMany({});

        const remainingOrders = await tx.order.count();
        if (remainingOrders !== 0) {
            throw new Error(`Expected 0 remaining orders after deletion, found ${remainingOrders}. Rolling back.`);
        }

        const [usersAfter, materialsAfter, packagesAfter, packageFilesAfter, remainingNotifs] = await Promise.all([
            tx.user.count(),
            tx.material.count(),
            tx.package.count(),
            tx.packageFile.count(),
            tx.notification.count(),
        ]);

        if (
            usersAfter !== currentPreview.preserved.users ||
            materialsAfter !== currentPreview.preserved.materials ||
            packagesAfter !== currentPreview.preserved.packages ||
            packageFilesAfter !== currentPreview.preserved.packageFiles
        ) {
            throw new Error('Preserved table counts changed unexpectedly. Rolling back.');
        }

        return {
            backupFile: backup.backupFile,
            deleted: {
                ordersDeleted: deletedOrders.count,
                accessGrantsRevoked: currentPreview.affected.accessGrantsToRevoke,
                paymentNotificationsDeleted: deletedNotifications.count,
                invoicesDeleted: 0,
            },
            after: {
                remainingOrders,
                completedOrderBlocksRemaining: 0,
                users: usersAfter,
                materials: materialsAfter,
                packages: packagesAfter,
                packageFiles: packageFilesAfter,
                remainingNotifications: remainingNotifs,
            },
            notes: {
                access: 'Course/PDF access is derived from Order.status = COMPLETED; all users can now repurchase active items via Cashfree.',
                invoices: 'Email-only via sendInvoiceEmail (no Invoice table in schema).',
                dashboardStats: 'Purchase history and sales totals are computed dynamically from Order and are now cleared.',
            },
        };
    });

    console.log('\nReset complete (committed atomically):');
    console.log(JSON.stringify(summary, null, 2));
    return { dryRun: false, summary };
}

async function main() {
    const options = parseArgs(process.argv.slice(2));
    const databaseUrl = process.env.DATABASE_URL;
    const target = parseDatabaseTarget(databaseUrl);

    const pool = new Pool({ connectionString: databaseUrl });
    const adapter = new PrismaPg(pool);
    const prisma = new PrismaClient({ adapter });

    try {
        await executeReset(prisma, options, databaseUrl, target);
    } finally {
        await prisma.$disconnect();
        await pool.end();
    }
}

if (require.main === module) {
    main().catch((err) => {
        console.error(`reset-orders-and-payments failed: ${err instanceof Error ? err.message : String(err)}`);
        process.exit(1);
    });
}

module.exports = {
    CONFIRM_PHRASE,
    buildPaymentNotificationWhere,
    executeReset,
    parseArgs,
    parseDatabaseTarget,
};
