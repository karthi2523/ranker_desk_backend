const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const {
    assertDevelopmentEnvironment,
    parseArgs,
    resetTestPurchases,
} = require('../scripts/reset-test-purchase.cjs');

const scriptPath = path.join(__dirname, '..', 'scripts', 'reset-test-purchase.cjs');

test('environment guards block production NODE_ENV, Cashfree PRODUCTION, and non-local DB hosts', () => {
    assert.throws(
        () => assertDevelopmentEnvironment({ NODE_ENV: 'production', CASHFREE_ENV: 'SANDBOX', DATABASE_URL: 'postgresql://u:p@127.0.0.1:5432/db' }),
        /NODE_ENV=production/
    );
    assert.throws(
        () => assertDevelopmentEnvironment({ NODE_ENV: 'development', CASHFREE_ENV: 'PRODUCTION', DATABASE_URL: 'postgresql://u:p@127.0.0.1:5432/db' }),
        /CASHFREE_ENV=PRODUCTION/
    );
    assert.throws(
        () => assertDevelopmentEnvironment({ NODE_ENV: 'development', CASHFREE_ENV: 'SANDBOX', DATABASE_URL: 'postgresql://u:p@prod.example.com:5432/db' }),
        /non-local database host/
    );
    assert.doesNotThrow(() =>
        assertDevelopmentEnvironment({ NODE_ENV: 'development', CASHFREE_ENV: 'SANDBOX', DATABASE_URL: 'postgresql://u:p@localhost:5432/ranker_desk' })
    );
});

test('argument parsing enforces --confirm-reset-all for --all and rejects invalid combinations', () => {
    assert.throws(() => parseArgs(['--all']), /--confirm-reset-all/);
    assert.throws(() => parseArgs(['--all', 'RD_1234567890abcdef']), /Do not pass a merchantOrderId/);
    assert.throws(() => parseArgs([]), /Usage:/);
    assert.throws(() => parseArgs(['--unknown']), /Unknown flag/);
    assert.throws(() => parseArgs(['bad id!']), /Invalid merchantOrderId/);

    assert.deepEqual(parseArgs(['--all', '--dry-run']), {
        all: true,
        dryRun: true,
        confirmResetAll: false,
        merchantOrderId: null,
    });
    assert.deepEqual(parseArgs(['--all', '--confirm-reset-all']), {
        all: true,
        dryRun: false,
        confirmResetAll: true,
        merchantOrderId: null,
    });
    assert.deepEqual(parseArgs(['RD_1234567890abcdef', '--dry-run']), {
        all: false,
        dryRun: true,
        confirmResetAll: false,
        merchantOrderId: 'RD_1234567890abcdef',
    });
});

test('CLI exits non-zero when --all is called without --confirm-reset-all', () => {
    const res = spawnSync(process.execPath, [scriptPath, '--all'], {
        env: {
            ...process.env,
            NODE_ENV: 'development',
            CASHFREE_ENV: 'SANDBOX',
            DATABASE_URL: 'postgresql://u:p@127.0.0.1:5432/ranker_desk',
        },
        encoding: 'utf8',
    });
    assert.equal(res.status, 1);
    assert.match(res.stderr, /--confirm-reset-all/);
});

const now = new Date('2026-12-19T08:00:00Z');
const makeStore = () => ({
    orders: [
        { id: 'o1', userId: 'u1', merchantOrderId: 'RD_1111', status: 'COMPLETED', createdAt: now, updatedAt: now, package: { id: 'p1', title: 'Pack A' }, material: null },
        { id: 'o2', userId: 'u2', merchantOrderId: 'RD_2222', status: 'PENDING', createdAt: now, updatedAt: now, package: null, material: { id: 'm1', title: 'Mat B' } },
    ],
    notifications: [
        { id: 'n1', userId: 'u1', type: 'SUCCESS', title: 'Payment Successful!', message: 'You have successfully unlocked: Pack A. Access it in your vault.', createdAt: now },
        { id: 'n2', userId: 'u1', type: 'INFO', title: 'Verification Code Sent', message: 'OTP sent.', createdAt: now },
    ],
});

function createMockPrisma(store, failOrderDelete = false) {
    return {
        async $transaction(fn) {
            const snapshot = {
                orders: [...store.orders],
                notifications: [...store.notifications],
            };
            const tx = {
                order: {
                    async findMany({ where }) {
                        return where.merchantOrderId
                            ? snapshot.orders.filter((o) => o.merchantOrderId === where.merchantOrderId)
                            : [...snapshot.orders];
                    },
                    async deleteMany({ where }) {
                        if (failOrderDelete) throw new Error('Simulated DB failure');
                        const ids = new Set(where.id.in);
                        const before = snapshot.orders.length;
                        snapshot.orders = snapshot.orders.filter((o) => !ids.has(o.id));
                        return { count: before - snapshot.orders.length };
                    },
                },
                notification: {
                    async findMany({ where }) {
                        return snapshot.notifications.filter((n) =>
                            n.userId === where.userId &&
                            n.type === where.type &&
                            where.OR.some(m => m.eventKey ? m.eventKey === n.eventKey : !n.eventKey && m.title === n.title && m.message === n.message) &&
                            n.createdAt >= where.createdAt.gte &&
                            n.createdAt <= where.createdAt.lte
                        );
                    },
                    async deleteMany({ where }) {
                        const ids = new Set(where.id.in);
                        const before = snapshot.notifications.length;
                        snapshot.notifications = snapshot.notifications.filter((n) => !ids.has(n.id));
                        return { count: before - snapshot.notifications.length };
                    },
                },
            };
            const result = await fn(tx);
            // Commit snapshot only if fn resolved without throwing
            store.orders = snapshot.orders;
            store.notifications = snapshot.notifications;
            return result;
        },
    };
}

test('dry-run lists counts without deleting and confirmed --all deletes atomically with rollback on failure', async () => {
    // 1. Dry run leaves everything untouched
    const dryStore = makeStore();
    const dryResult = await resetTestPurchases(createMockPrisma(dryStore), {
        all: true, dryRun: true, confirmResetAll: false, merchantOrderId: null,
    });
    assert.equal(dryResult.dryRun, true);
    assert.deepEqual(dryResult.counts, {
        ordersToDelete: 2,
        accessGrantsToRevoke: 1,
        notificationsToDelete: 1,
        invoicesToDelete: 0,
    });
    assert.equal(dryStore.orders.length, 2);
    assert.equal(dryStore.notifications.length, 2);

    // 2. Failure inside transaction rolls back notifications too
    const failStore = makeStore();
    await assert.rejects(
        () => resetTestPurchases(createMockPrisma(failStore, true), {
            all: true, dryRun: false, confirmResetAll: true, merchantOrderId: null,
        }),
        /Simulated DB failure/
    );
    assert.equal(failStore.orders.length, 2);
    assert.equal(failStore.notifications.length, 2);

    // 3. Confirmed --all deletes all orders + matching purchase-success notification only
    const liveStore = makeStore();
    const liveResult = await resetTestPurchases(createMockPrisma(liveStore), {
        all: true, dryRun: false, confirmResetAll: true, merchantOrderId: null,
    });
    assert.deepEqual(liveResult.counts, {
        ordersDeleted: 2,
        accessGrantsRevoked: 1,
        notificationsDeleted: 1,
        invoicesDeleted: 0,
    });
    assert.equal(liveStore.orders.length, 0);
    assert.deepEqual(liveStore.notifications.map((n) => n.id), ['n2']);
});

test('purchase dry-run matches a keyed completion without a product title in the message', async () => {
    const store = makeStore();
    store.notifications[0].eventKey = 'order:o1:COMPLETED';
    store.notifications[0].message = 'Your purchase is available in your vault.';
    const result = await resetTestPurchases(createMockPrisma(store), {
        all: true, dryRun: true, confirmResetAll: false, merchantOrderId: null,
    });
    assert.equal(result.counts.notificationsToDelete, 1);
    assert.equal(store.notifications.length, 2);
});
