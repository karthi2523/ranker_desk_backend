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
    const prevNodeEnv = process.env.NODE_ENV;
    const prevAppId = process.env.CASHFREE_APP_ID;
    const prevSecret = process.env.CASHFREE_SECRET_KEY;
    const prevApiVersion = process.env.CASHFREE_API_VERSION;
    const prevFrontend = process.env.FRONTEND_URL;
    const prevReturn = process.env.CASHFREE_RETURN_URL;
    try {
        process.env.CASHFREE_ENV = 'INVALID_MODE';
        assert.equal(cf.getCashfreeConfig(), null);
        assert.equal(cf.getCashfreeConfigStatus().reason, 'INVALID_ENV');

        delete process.env.CASHFREE_APP_ID;
        assert.equal(cf.getCashfreeConfigStatus().reason, 'MISSING_APP_ID');
        process.env.CASHFREE_APP_ID = 'cf_test_app_id';

        delete process.env.CASHFREE_SECRET_KEY;
        assert.equal(cf.getCashfreeConfigStatus().reason, 'MISSING_SECRET_KEY');
        process.env.CASHFREE_SECRET_KEY = secret;

        delete process.env.CASHFREE_ENV;
        process.env.NODE_ENV = 'production';
        assert.equal(cf.getCashfreeConfigStatus().reason, 'MISSING_ENV');
        process.env.CASHFREE_ENV = 'PRODUCTION';

        process.env.CASHFREE_API_VERSION = 'invalid-date';
        assert.equal(cf.getCashfreeConfigStatus().reason, 'INVALID_API_VERSION');
        delete process.env.CASHFREE_API_VERSION;

        // PRODUCTION selects CFEnvironment.PRODUCTION and enforces HTTPS return URLs
        process.env.CASHFREE_ENV = 'PRODUCTION';
        process.env.CASHFREE_SECRET_KEY = 'cfsk_ma_prod_example_placeholder';
        process.env.FRONTEND_URL = 'https://rankerdesk.com';
        delete process.env.CASHFREE_RETURN_URL;
        const prodConfig = cf.getCashfreeConfig();
        assert.ok(prodConfig);
        assert.equal(prodConfig.env, CFEnvironment.PRODUCTION);
        assert.equal(prodConfig.envName, 'PRODUCTION');
        assert.equal(
            cf.buildReturnUrl(id1),
            `https://rankerdesk.com/payment/return?merchantOrderId=${id1}`
        );

        // Supports explicit CASHFREE_RETURN_URL with {order_id} template
        process.env.CASHFREE_RETURN_URL = 'https://rankerdesk.com/payment/return?order_id={order_id}';
        assert.equal(
            cf.buildReturnUrl(id1),
            'https://rankerdesk.com/payment/return?order_id={order_id}'
        );

        // Rejects non-HTTPS return URLs in PRODUCTION
        process.env.CASHFREE_RETURN_URL = 'http://rankerdesk.com/payment/return';
        assert.throws(() => cf.buildReturnUrl(id1));
        delete process.env.CASHFREE_RETURN_URL;
        process.env.FRONTEND_URL = 'http://localhost:3000';
        assert.throws(() => cf.buildReturnUrl(id1));

        // Rejects mismatched secret key prefixes across environments
        process.env.FRONTEND_URL = 'https://rankerdesk.com';
        process.env.CASHFREE_SECRET_KEY = 'cfsk_ma_test_example_placeholder';
        assert.equal(cf.getCashfreeConfig(), null);
        assert.equal(cf.getCashfreeConfigStatus().reason, 'ENV_SECRET_MISMATCH');
        process.env.CASHFREE_ENV = 'SANDBOX';
        process.env.CASHFREE_SECRET_KEY = 'cfsk_ma_prod_example_placeholder';
        assert.equal(cf.getCashfreeConfig(), null);
        assert.equal(cf.getCashfreeConfigStatus().reason, 'ENV_SECRET_MISMATCH');
    } finally {
        if (prevEnv === undefined) delete process.env.CASHFREE_ENV;
        else process.env.CASHFREE_ENV = prevEnv;
        if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
        else process.env.NODE_ENV = prevNodeEnv;
        if (prevAppId === undefined) delete process.env.CASHFREE_APP_ID;
        else process.env.CASHFREE_APP_ID = prevAppId;
        if (prevSecret === undefined) delete process.env.CASHFREE_SECRET_KEY;
        else process.env.CASHFREE_SECRET_KEY = prevSecret;
        if (prevApiVersion === undefined) delete process.env.CASHFREE_API_VERSION;
        else process.env.CASHFREE_API_VERSION = prevApiVersion;
        process.env.FRONTEND_URL = prevFrontend;
        if (prevReturn === undefined) delete process.env.CASHFREE_RETURN_URL;
        else process.env.CASHFREE_RETURN_URL = prevReturn;
    }

    assert.deepEqual(
        cf.extractCashfreeError({ code: 'ECONNABORTED' }),
        { status: undefined, code: undefined, type: undefined, networkCode: 'ECONNABORTED' }
    );
    assert.deepEqual(
        cf.extractCashfreeError({ response: { status: 401, data: { code: 'authentication_failed', type: 'authentication_error' } } }),
        { status: 401, code: 'authentication_failed', type: 'authentication_error', networkCode: undefined }
    );

    const sanitized = cf.sanitizeCashfreePaymentDetails(
        { cf_order_id: '999', order_id: id1, order_status: 'PAID', order_amount: 10, order_currency: 'INR' },
        [{ cf_payment_id: '777', payment_group: 'upi', payment_status: 'SUCCESS', payment_amount: 10, payment_currency: 'INR' }]
    );
    assert.equal(sanitized.cfOrderId, '999');
    assert.equal(sanitized.attempts[0].cfPaymentId, '777');
    assert.equal(sanitized.attempts[0].paymentGroup, 'upi');
});
