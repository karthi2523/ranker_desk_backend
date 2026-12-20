const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { CFEnvironment } = require('cashfree-pg');

test('Cashfree helpers validate config, convert rupees/paise safely, normalize phones, and verify raw webhook signatures', () => {
    const secret = crypto.randomBytes(24).toString('hex');
    process.env.CASHFREE_ENV = 'SANDBOX';
    process.env.CASHFREE_APP_ID = 'cf_test_app_id';
    process.env.CASHFREE_SECRET_KEY = secret;
    delete process.env.CASHFREE_API_VERSION;
    delete process.env.CASHFREE_RETURN_URL;
    process.env.FRONTEND_URL = 'https://app.example.org';

    const cf = require('../dist/utils/cashfree');
    const config = cf.getCashfreeConfig();
    assert.ok(config);
    assert.equal(config.env, CFEnvironment.SANDBOX);
    assert.equal(config.envName, 'SANDBOX');
    assert.equal(cf.isCashfreeWebhookConfigured(), true);

    assert.equal(cf.rupeesToPaise(19.99), 1999);
    assert.equal(cf.rupeesToPaise(100), 10000);
    assert.equal(cf.rupeesToPaise(0), 0);
    assert.equal(cf.paiseToRupees(1999), 19.99);
    assert.throws(() => cf.rupeesToPaise(Number.NaN));
    assert.throws(() => cf.rupeesToPaise(21474836.48));

    const id1 = cf.generateMerchantOrderId();
    const id2 = cf.generateMerchantOrderId();
    assert.match(id1, /^RD_[a-f0-9]{32}$/);
    assert.notEqual(id1, id2);

    assert.equal(cf.normalizeCustomerPhone('+91 98765 43210', 'SANDBOX'), '9876543210');
    assert.equal(cf.normalizeCustomerPhone('9876543210', 'PRODUCTION'), '9876543210');
    assert.equal(cf.normalizeCustomerPhone('', 'SANDBOX'), '9999999999');
    assert.equal(cf.normalizeCustomerPhone('', 'PRODUCTION'), null);

    assert.equal(
        cf.buildReturnUrl(id1),
        `https://app.example.org/payment/return?merchantOrderId=${id1}`
    );

    const rawBody = JSON.stringify({
        type: 'PAYMENT_SUCCESS_WEBHOOK',
        data: { order: { order_id: id1 } },
    });
    const timestamp = '1700000000000';
    const validSig = crypto
        .createHmac('sha256', secret)
        .update(`${timestamp}${rawBody}`)
        .digest('base64');

    const event = cf.verifyCashfreeWebhookSignature(validSig, rawBody, timestamp);
    assert.equal(event.type, 'PAYMENT_SUCCESS_WEBHOOK');
    assert.equal(event.object.data.order.order_id, id1);

    assert.throws(() => cf.verifyCashfreeWebhookSignature('invalid', rawBody, timestamp));
    assert.throws(() => cf.verifyCashfreeWebhookSignature(validSig, rawBody + ' ', timestamp));
    assert.throws(() => cf.verifyCashfreeWebhookSignature(validSig, rawBody, '1700000000001'));
    assert.throws(() => cf.verifyCashfreeWebhookSignature(undefined, rawBody, timestamp));
    assert.throws(() => cf.verifyCashfreeWebhookSignature(validSig, rawBody, undefined));

    const prevEnv = process.env.CASHFREE_ENV;
    process.env.CASHFREE_ENV = 'INVALID_MODE';
    try {
        assert.equal(cf.getCashfreeConfig(), null);
    } finally {
        process.env.CASHFREE_ENV = prevEnv;
    }

    const sanitized = cf.sanitizeCashfreePaymentDetails(
        { cf_order_id: '999', order_id: id1, order_status: 'PAID', order_amount: 10, order_currency: 'INR' },
        [{ cf_payment_id: '777', payment_group: 'upi', payment_status: 'SUCCESS', payment_amount: 10, payment_currency: 'INR' }]
    );
    assert.equal(sanitized.cfOrderId, '999');
    assert.equal(sanitized.attempts[0].cfPaymentId, '777');
    assert.equal(sanitized.attempts[0].paymentGroup, 'upi');
});
