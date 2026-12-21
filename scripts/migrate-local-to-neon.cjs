'use strict';

require('dotenv/config');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { PrismaClient } = require('@prisma/client');
const { PrismaPg } = require('@prisma/adapter-pg');
const { Pool } = require('pg');

const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

function findPostgresTool(toolName) {
    const exeName = process.platform === 'win32' ? `${toolName}.exe` : toolName;
    const onPath = spawnSync(process.platform === 'win32' ? 'where' : 'which', [toolName], {
        encoding: 'utf8',
    });
    if (onPath.status === 0 && onPath.stdout.trim()) {
        return onPath.stdout.trim().split(/\r?\n/)[0].trim();
    }

    if (process.platform === 'win32') {
        const pgRoot = 'C:\\Program Files\\PostgreSQL';
        if (fs.existsSync(pgRoot)) {
            for (const version of fs.readdirSync(pgRoot).sort().reverse()) {
                const candidate = path.join(pgRoot, version, 'bin', exeName);
                if (fs.existsSync(candidate)) return candidate;
            }
        }
    }

    throw new Error(`Could not locate ${exeName}. Ensure PostgreSQL client tools are installed.`);
}

function cleanLibpqUrl(rawUrl) {
    const parsed = new URL(rawUrl);
    // Strip Prisma-only query parameters that libpq/pg_dump/pg_restore reject
    parsed.searchParams.delete('schema');
    return parsed.toString();
}

function redactTarget(rawUrl) {
    const parsed = new URL(rawUrl);
    return {
        host: parsed.hostname,
        port: parsed.port || '5432',
        database: parsed.pathname.replace(/^\/+/, '') || '(default)',
        isLocal: LOCAL_HOSTS.has(parsed.hostname.toLowerCase()),
        isPooler: parsed.hostname.toLowerCase().includes('-pooler.'),
        sslmode: parsed.searchParams.get('sslmode') || '(default)',
    };
}

function parseArgs(argv) {
    const flags = new Set();
    let backupFile = null;
    for (const arg of argv) {
        if (arg === '--backup-only' || arg === '--dry-run' || arg === '--confirm-migrate-to-neon') {
            flags.add(arg);
        } else if (arg.startsWith('--use-backup=')) {
            backupFile = arg.slice('--use-backup='.length).trim();
        } else {
            throw new Error(
                `Unknown argument "${arg}". Allowed: --backup-only, --dry-run, --confirm-migrate-to-neon, --use-backup=<path>`
            );
        }
    }
    return {
        backupOnly: flags.has('--backup-only'),
        dryRun: flags.has('--dry-run'),
        confirmMigrate: flags.has('--confirm-migrate-to-neon'),
        backupFile,
    };
}

function createLocalBackup(pgDump, sourceUrl, dbName) {
    const backupDir = path.join(process.cwd(), 'backups');
    fs.mkdirSync(backupDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const safeDb = dbName.replace(/[^a-zA-Z0-9_-]/g, '_');
    const backupPath = path.join(backupDir, `${safeDb}-local-backup-${stamp}.dump`);

    const dumpArgs = [
        '--format=custom',
        '--no-owner',
        '--no-privileges',
        '--file',
        backupPath,
        cleanLibpqUrl(sourceUrl),
    ];

    const res = spawnSync(pgDump, dumpArgs, { encoding: 'utf8' });
    if (res.status !== 0) {
        if (fs.existsSync(backupPath)) fs.rmSync(backupPath, { force: true });
        throw new Error(`pg_dump failed (exit ${res.status}): ${(res.stderr || '').trim()}`);
    }

    const bytes = fs.statSync(backupPath).size;
    if (bytes === 0) {
        fs.rmSync(backupPath, { force: true });
        throw new Error('pg_dump produced an empty backup file.');
    }
    return { backupPath, bytes };
}

function verifyBackupArchive(pgRestore, backupPath) {
    if (!fs.existsSync(backupPath)) {
        throw new Error(`Backup file not found: ${backupPath}`);
    }
    const res = spawnSync(pgRestore, ['--list', backupPath], { encoding: 'utf8' });
    if (res.status !== 0) {
        throw new Error(`Backup archive check failed: ${(res.stderr || '').trim()}`);
    }
    const lines = res.stdout.split(/\r?\n/).filter((l) => l.trim() && !l.trim().startsWith(';'));
    return { entryCount: lines.length };
}

async function inspectDatabase(connectionString) {
    const pool = new Pool({ connectionString });
    try {
        const version = (await pool.query('SHOW server_version')).rows[0].server_version;
        const tablesRes = await pool.query(`
            SELECT table_name FROM information_schema.tables
            WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
            ORDER BY table_name
        `);
        const tableCounts = {};
        for (const { table_name } of tablesRes.rows) {
            const countRes = await pool.query(`SELECT COUNT(*)::int AS count FROM public."${table_name}"`);
            tableCounts[table_name] = countRes.rows[0].count;
        }
        const indexCount = (
            await pool.query(`SELECT COUNT(*)::int AS count FROM pg_indexes WHERE schemaname = 'public'`)
        ).rows[0].count;
        const constraintsRes = await pool.query(`
            SELECT contype, COUNT(*)::int AS count
            FROM pg_constraint c
            JOIN pg_namespace n ON n.oid = c.connamespace
            WHERE n.nspname = 'public'
            GROUP BY contype ORDER BY contype
        `);
        const sequences = (
            await pool.query(`
                SELECT sequencename, last_value FROM pg_sequences
                WHERE schemaname = 'public' ORDER BY sequencename
            `)
        ).rows;
        const migrations = tableCounts._prisma_migrations !== undefined
            ? (
                await pool.query(`
                    SELECT migration_name, finished_at IS NOT NULL AS applied, rolled_back_at IS NOT NULL AS rolled_back
                    FROM public."_prisma_migrations" ORDER BY started_at
                `)
            ).rows
            : [];

        return { version, tables: tableCounts, indexCount, constraints: constraintsRes.rows, sequences, migrations };
    } finally {
        await pool.end();
    }
}

async function verifyIntegrityAndPrisma(destUrl, expectedCounts) {
    const pool = new Pool({ connectionString: destUrl });
    const adapter = new PrismaPg(pool);
    const prisma = new PrismaClient({ adapter });
    try {
        const [users, materials, packages, packageFiles, orders, notifications, sessions] = await Promise.all([
            prisma.user.count(),
            prisma.material.count(),
            prisma.package.count(),
            prisma.packageFile.count(),
            prisma.order.count(),
            prisma.notification.count(),
            prisma.session.count(),
        ]);

        const prismaCounts = {
            User: users,
            Material: materials,
            Package: packages,
            PackageFile: packageFiles,
            Order: orders,
            Notification: notifications,
            Session: sessions,
        };
        for (const [model, count] of Object.entries(prismaCounts)) {
            if (expectedCounts[model] !== count) {
                throw new Error(`Prisma count mismatch for ${model}: expected ${expectedCounts[model]}, got ${count}`);
            }
        }

        const orphanOrders = (
            await pool.query(`
                SELECT COUNT(*)::int AS count FROM public."Order" o
                LEFT JOIN public."User" u ON u.id = o."userId"
                LEFT JOIN public."Material" m ON m.id = o."materialId"
                LEFT JOIN public."Package" p ON p.id = o."packageId"
                WHERE u.id IS NULL
                   OR (o."materialId" IS NOT NULL AND m.id IS NULL)
                   OR (o."packageId" IS NOT NULL AND p.id IS NULL)
                   OR num_nonnulls(o."materialId", o."packageId") <> 1
            `)
        ).rows[0].count;

        const orphanPkgFiles = (
            await pool.query(`
                SELECT COUNT(*)::int AS count FROM public."PackageFile" pf
                LEFT JOIN public."Package" p ON p.id = pf."packageId"
                WHERE p.id IS NULL
            `)
        ).rows[0].count;

        if (orphanOrders !== 0 || orphanPkgFiles !== 0) {
            throw new Error(`Integrity check failed: orphanOrders=${orphanOrders}, orphanPkgFiles=${orphanPkgFiles}`);
        }

        return { prismaCounts, orphanOrders, orphanPkgFiles };
    } finally {
        await prisma.$disconnect();
        await pool.end();
    }
}

async function main() {
    const args = parseArgs(process.argv.slice(2));
    const pgDump = findPostgresTool('pg_dump');
    const pgRestore = findPostgresTool('pg_restore');
    console.log('PostgreSQL tools located:', { pgDump, pgRestore });

    const sourceUrl = process.env.DATABASE_URL;
    if (!sourceUrl) throw new Error('DATABASE_URL is not set.');
    const sourceTarget = redactTarget(sourceUrl);
    if (!sourceTarget.isLocal) {
        throw new Error(`Refusing to treat non-local host "${sourceTarget.host}" as the local source database.`);
    }

    const sourceInfo = await inspectDatabase(sourceUrl);
    console.log('Source database:', { ...sourceTarget, version: sourceInfo.version });
    console.log('Source table counts:', sourceInfo.tables);

    // Step 1: Ensure we have a verified local backup archive
    let backupPath;
    let backupBytes;
    if (args.backupFile) {
        backupPath = path.resolve(args.backupFile);
        backupBytes = fs.statSync(backupPath).size;
    } else {
        const created = createLocalBackup(pgDump, sourceUrl, sourceTarget.database);
        backupPath = created.backupPath;
        backupBytes = created.bytes;
    }
    const archiveCheck = verifyBackupArchive(pgRestore, backupPath);
    console.log('Verified local backup:', {
        backupPath,
        bytes: backupBytes,
        archiveEntries: archiveCheck.entryCount,
    });

    if (args.backupOnly) {
        console.log('Backup-only mode complete. Local database was not modified.');
        return;
    }

    // Step 2: Validate destination Neon direct connection string
    const neonUrl = process.env.NEON_DATABASE_URL?.trim();
    if (!neonUrl) {
        throw new Error(
            'NEON_DATABASE_URL is not set. Set the Neon DIRECT connection string in your local shell environment and retry.'
        );
    }
    const destTarget = redactTarget(neonUrl);
    if (destTarget.isLocal) {
        throw new Error('NEON_DATABASE_URL points to a local host. Expected a Neon cloud PostgreSQL URL.');
    }
    if (destTarget.isPooler) {
        console.warn(
            'WARNING: NEON_DATABASE_URL uses a -pooler host. Use the DIRECT (non-pooler) Neon connection string for pg_restore.'
        );
    }
    if (destTarget.sslmode === 'disable') {
        throw new Error('Refusing to connect to Neon with sslmode=disable.');
    }

    const destBefore = await inspectDatabase(neonUrl);
    console.log('Destination database:', { ...destTarget, version: destBefore.version });

    const existingTables = Object.keys(destBefore.tables);
    if (existingTables.length > 0) {
        throw new Error(
            `ABORTING: Destination database is NOT empty (${existingTables.length} table(s) already exist: ${existingTables.join(', ')}). No data was overwritten.`
        );
    }
    console.log('Verified destination database is EMPTY (0 tables in public schema).');

    const sourceMajor = Number(String(sourceInfo.version).split('.')[0]);
    const destMajor = Number(String(destBefore.version).split('.')[0]);
    if (Number.isFinite(sourceMajor) && Number.isFinite(destMajor) && destMajor < sourceMajor) {
        console.warn(
            `WARNING: Destination PostgreSQL major version (${destMajor}) is older than source (${sourceMajor}). Verify pg_restore compatibility.`
        );
    }

    if (args.dryRun || !args.confirmMigrate) {
        console.log('Dry-run complete — no data written to Neon.');
        console.log('To perform the migration, re-run with: --confirm-migrate-to-neon');
        return;
    }

    // Step 3: Restore atomically into Neon using pg_restore
    console.log('Starting atomic pg_restore into Neon...');
    const restoreArgs = [
        '--format=custom',
        '--no-owner',
        '--no-privileges',
        '--single-transaction',
        '--exit-on-error',
        '--dbname',
        cleanLibpqUrl(neonUrl),
        backupPath,
    ];
    const restoreRes = spawnSync(pgRestore, restoreArgs, { encoding: 'utf8' });
    if (restoreRes.status !== 0) {
        throw new Error(`pg_restore failed (exit ${restoreRes.status}): ${(restoreRes.stderr || '').trim()}`);
    }
    console.log('pg_restore completed successfully.');

    // Step 4: Verify table counts, indexes, constraints, sequences, migrations, integrity, and Prisma connectivity
    const destAfter = await inspectDatabase(neonUrl);
    const sourceTableNames = Object.keys(sourceInfo.tables).sort();
    const destTableNames = Object.keys(destAfter.tables).sort();

    if (JSON.stringify(sourceTableNames) !== JSON.stringify(destTableNames)) {
        throw new Error(
            `Table list mismatch! Source: [${sourceTableNames.join(', ')}], Dest: [${destTableNames.join(', ')}]`
        );
    }
    for (const table of sourceTableNames) {
        if (sourceInfo.tables[table] !== destAfter.tables[table]) {
            throw new Error(
                `Row count mismatch on "${table}": source=${sourceInfo.tables[table]}, dest=${destAfter.tables[table]}`
            );
        }
    }
    if (sourceInfo.indexCount !== destAfter.indexCount) {
        throw new Error(`Index count mismatch: source=${sourceInfo.indexCount}, dest=${destAfter.indexCount}`);
    }
    if (JSON.stringify(sourceInfo.constraints) !== JSON.stringify(destAfter.constraints)) {
        throw new Error(
            `Constraint count mismatch: source=${JSON.stringify(sourceInfo.constraints)}, dest=${JSON.stringify(destAfter.constraints)}`
        );
    }
    if (JSON.stringify(sourceInfo.sequences) !== JSON.stringify(destAfter.sequences)) {
        throw new Error(
            `Sequence mismatch: source=${JSON.stringify(sourceInfo.sequences)}, dest=${JSON.stringify(destAfter.sequences)}`
        );
    }
    if (JSON.stringify(sourceInfo.migrations) !== JSON.stringify(destAfter.migrations)) {
        throw new Error(
            `Prisma migration history mismatch: source=${JSON.stringify(sourceInfo.migrations)}, dest=${JSON.stringify(destAfter.migrations)}`
        );
    }

    const prismaCheck = await verifyIntegrityAndPrisma(neonUrl, sourceInfo.tables);

    console.log('\nMIGRATION VERIFIED SUCCESSFULLY:');
    console.log(
        JSON.stringify(
            {
                backupPath,
                tablesVerified: destAfter.tables,
                indexCount: destAfter.indexCount,
                constraints: destAfter.constraints,
                sequencesCount: destAfter.sequences.length,
                prismaMigrationsCount: destAfter.migrations.length,
                prismaConnectivity: prismaCheck.prismaCounts,
                orphanOrders: prismaCheck.orphanOrders,
                orphanPackageFiles: prismaCheck.orphanPkgFiles,
            },
            null,
            2
        )
    );
}

if (require.main === module) {
    main().catch((err) => {
        console.error(`migrate-local-to-neon failed: ${err instanceof Error ? err.message : String(err)}`);
        process.exit(1);
    });
}

module.exports = {
    cleanLibpqUrl,
    findPostgresTool,
    parseArgs,
    redactTarget,
};
