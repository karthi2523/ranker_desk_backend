const test = require('node:test');
const assert = require('node:assert/strict');
const {
    CONFIRM_PHRASE,
    buildPaymentNotificationWhere,
    parseArgs,
    parseDatabaseTarget,
} = require('../scripts/reset-orders-and-payments.cjs');

test('reset-orders-and-payments defaults to dry-run and validates explicit confirmation', () => {
    assert.deepEqual(parseArgs([]), {
        dryRun: true,
        confirmPhrase: '',
        allowNonLocal: false,
        confirmDb: '',
    });
    assert.deepEqual(parseArgs(['--dry-run']), {
        dryRun: true,
        confirmPhrase: '',
        allowNonLocal: false,
        confirmDb: '',
    });
    assert.throws(() => parseArgs(['--confirm=WRONG']), /Invalid confirmation phrase/);
    assert.throws(() => parseArgs(['--force']), /Unknown argument/);

    assert.deepEqual(parseArgs([`--confirm=${CONFIRM_PHRASE}`]), {
        dryRun: false,
        confirmPhrase: CONFIRM_PHRASE,
        allowNonLocal: false,
        confirmDb: '',
    });
});

test('parseDatabaseTarget identifies local vs remote hosts without exposing credentials', () => {
    const local = parseDatabaseTarget('postgresql://secret_user:secret_pass@127.0.0.1:5432/ranker_desk?schema=public');
    assert.deepEqual(local, {
        host: '127.0.0.1',
        port: '5432',
        dbName: 'ranker_desk',
        isLocal: true,
    });
    const remote = parseDatabaseTarget('postgresql://u:p@dpg-xyz.oregon-postgres.render.com:5432/ranker_prod');
    assert.equal(remote.isLocal, false);
    assert.equal(remote.dbName, 'ranker_prod');
    assert.throws(() => parseDatabaseTarget(''), /DATABASE_URL is not set/);
});

test('payment notification matcher covers current and legacy order notifications without touching general ones', () => {
    const where = buildPaymentNotificationWhere(['ord-1', 'ord-2']);
    assert.ok(Array.isArray(where.OR));
    assert.ok(where.OR.some((c) => c.category?.in?.includes('PAYMENT') && c.category?.in?.includes('SALE')));
    assert.ok(where.OR.some((c) => c.referenceId?.in?.includes('ord-1')));
    assert.ok(where.OR.some((c) => c.eventKey?.startsWith === 'order:'));
    assert.ok(where.OR.some((c) => c.title?.in?.includes('Payment Successful!')));
});
