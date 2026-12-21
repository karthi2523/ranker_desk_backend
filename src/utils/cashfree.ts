import crypto from 'crypto';
import {
    Cashfree,
    CFEnvironment,
    CreateOrderRequest,
    OrderEntity,
    PaymentEntity,
    PGWebhookEvent,
    RefundEntity,
} from 'cashfree-pg';

export type CashfreeEnvName = 'SANDBOX' | 'PRODUCTION';

export interface CashfreeConfig {
    appId: string;
    secretKey: string;
    env: CFEnvironment;
    envName: CashfreeEnvName;
    apiVersion?: string;
}

export type CashfreeConfigErrorReason =
    | 'MISSING_APP_ID'
    | 'MISSING_SECRET_KEY'
    | 'MISSING_ENV'
    | 'INVALID_ENV'
    | 'ENV_SECRET_MISMATCH'
    | 'INVALID_API_VERSION';

export type CashfreeConfigStatus =
    | { ok: true; config: CashfreeConfig }
    | { ok: false; reason: CashfreeConfigErrorReason; detail: string };

let cachedClient: Cashfree | null = null;
let cachedFingerprint: string | null = null;
let lastLoggedConfigIssue: string | null = null;

function reportConfigIssue(reason: CashfreeConfigErrorReason, detail: string): CashfreeConfigStatus {
    const key = `${reason}:${detail}`;
    if (lastLoggedConfigIssue !== key) {
        lastLoggedConfigIssue = key;
        console.error(`[Cashfree] Configuration unavailable (${reason}): ${detail}`);
    }
    return { ok: false, reason, detail };
}

export function getCashfreeConfigStatus(): CashfreeConfigStatus {
    const appId = process.env.CASHFREE_APP_ID?.trim();
    if (!appId) {
        return reportConfigIssue('MISSING_APP_ID', 'CASHFREE_APP_ID is missing or empty.');
    }

    const secretKey = process.env.CASHFREE_SECRET_KEY?.trim();
    if (!secretKey) {
        return reportConfigIssue('MISSING_SECRET_KEY', 'CASHFREE_SECRET_KEY is missing or empty.');
    }

    const rawEnv = process.env.CASHFREE_ENV?.trim().toUpperCase();
    // Require explicit SANDBOX or PRODUCTION in production deployments to prevent silent misconfiguration
    if (!rawEnv && process.env.NODE_ENV === 'production') {
        return reportConfigIssue(
            'MISSING_ENV',
            'CASHFREE_ENV must be explicitly set to SANDBOX or PRODUCTION when NODE_ENV=production.'
        );
    }

    const resolvedEnv = rawEnv || 'SANDBOX';
    if (resolvedEnv !== 'SANDBOX' && resolvedEnv !== 'PRODUCTION') {
        const quotedHint = /^["'].*["']$/.test(resolvedEnv) ? ' Remove surrounding quotes.' : '';
        return reportConfigIssue(
            'INVALID_ENV',
            `CASHFREE_ENV must be SANDBOX or PRODUCTION.${quotedHint}`
        );
    }

    const isProdSecret = secretKey.startsWith('cfsk_ma_prod_');
    const isTestSecret = secretKey.startsWith('cfsk_ma_test_');
    if ((resolvedEnv === 'PRODUCTION' && isTestSecret) || (resolvedEnv === 'SANDBOX' && isProdSecret)) {
        return reportConfigIssue(
            'ENV_SECRET_MISMATCH',
            `CASHFREE_ENV=${resolvedEnv} does not match the configured secret key prefix.`
        );
    }

    const env = resolvedEnv === 'PRODUCTION' ? CFEnvironment.PRODUCTION : CFEnvironment.SANDBOX;
    const apiVersion = process.env.CASHFREE_API_VERSION?.trim() || undefined;
    if (apiVersion && !/^\d{4}-\d{2}-\d{2}$/.test(apiVersion)) {
        return reportConfigIssue(
            'INVALID_API_VERSION',
            'CASHFREE_API_VERSION must match YYYY-MM-DD when set.'
        );
    }

    lastLoggedConfigIssue = null;
    return { ok: true, config: { appId, secretKey, env, envName: resolvedEnv, apiVersion } };
}

export function getCashfreeConfig(): CashfreeConfig | null {
    const status = getCashfreeConfigStatus();
    return status.ok ? status.config : null;
}

export function isCashfreeConfigured(): boolean {
    return getCashfreeConfig() !== null;
}

export function isCashfreeWebhookConfigured(): boolean {
    return isCashfreeConfigured();
}

export function getFrontendBaseUrl(): string {
    const raw = process.env.FRONTEND_URL?.trim() || 'http://localhost:3000';
    return raw.replace(/\/+$/, '');
}

function configFingerprint(config: CashfreeConfig): string {
    return crypto
        .createHash('sha256')
        .update(`${config.envName}|${config.appId}|${config.secretKey}|${config.apiVersion || ''}`)
        .digest('hex');
}

export function getCashfreeClient(): Cashfree {
    const config = getCashfreeConfig();
    if (!config) {
        throw new Error('Cashfree payment gateway is not configured');
    }

    const fingerprint = configFingerprint(config);
    if (cachedClient && cachedFingerprint === fingerprint) {
        return cachedClient;
    }

    // Disable SDK Sentry error analytics to avoid leaking metadata externally
    const client = new Cashfree(
        config.env,
        config.appId,
        config.secretKey,
        undefined,
        undefined,
        undefined,
        false
    );
    if (config.apiVersion) {
        client.XApiVersion = config.apiVersion;
    }
    cachedClient = client;
    cachedFingerprint = fingerprint;
    return client;
}

export function rupeesToPaise(amountInRupees: number): number {
    const numeric = Number(amountInRupees);
    if (!Number.isFinite(numeric)) {
        throw new Error('Invalid payment amount');
    }
    const paise = Math.round(Number((numeric * 100).toFixed(4)));
    if (!Number.isSafeInteger(paise) || paise < 0 || paise > 2147483647) {
        throw new Error('Payment amount exceeds safe bounds');
    }
    return paise;
}

export function paiseToRupees(paise: number): number {
    if (!Number.isSafeInteger(paise) || paise < 0) {
        throw new Error('Invalid amount in paise');
    }
    return Number((paise / 100).toFixed(2));
}

export function generateMerchantOrderId(): string {
    return `RD_${crypto.randomUUID().replace(/-/g, '')}`;
}

export function normalizeCustomerPhone(phone: string | null | undefined, envName: CashfreeEnvName): string | null {
    const digits = (phone || '').replace(/\D/g, '');
    if (digits.length === 10) return digits;
    if (digits.length === 12 && digits.startsWith('91')) return digits.slice(2);
    if (digits.length > 10 && envName === 'SANDBOX') return digits.slice(-10);
    return envName === 'SANDBOX' ? '9999999999' : null;
}

function optionalHttpsUrl(value: string | undefined): string | undefined {
    if (!value?.trim()) return undefined;
    try {
        const parsed = new URL(value.trim());
        if (parsed.protocol === 'https:' && !parsed.username && !parsed.password) {
            return parsed.toString();
        }
    } catch {
        // Ignore malformed optional URL
    }
    return undefined;
}

export function buildReturnUrl(merchantOrderId: string): string {
    const envName = (process.env.CASHFREE_ENV || '').trim().toUpperCase();
    const requireHttps = envName === 'PRODUCTION';
    const configured = process.env.CASHFREE_RETURN_URL?.trim();
    if (configured) {
        if (configured.includes('{order_id}')) {
            if (requireHttps && !configured.startsWith('https://')) {
                throw new Error('CASHFREE_RETURN_URL must use HTTPS in PRODUCTION mode');
            }
            return configured;
        }
        try {
            const url = new URL(configured);
            if (requireHttps && url.protocol !== 'https:') {
                throw new Error('CASHFREE_RETURN_URL must use HTTPS in PRODUCTION mode');
            }
            url.searchParams.set('merchantOrderId', merchantOrderId);
            return url.toString();
        } catch (err) {
            if (requireHttps) throw err;
            // Fall back to FRONTEND_URL below in non-production environments
        }
    }
    const baseUrl = getFrontendBaseUrl();
    if (requireHttps) {
        let parsed: URL;
        try {
            parsed = new URL(baseUrl);
        } catch {
            throw new Error('FRONTEND_URL must be a valid HTTPS URL in PRODUCTION mode');
        }
        if (parsed.protocol !== 'https:') {
            throw new Error('FRONTEND_URL must use HTTPS in PRODUCTION mode');
        }
    }
    return `${baseUrl}/payment/return?merchantOrderId=${encodeURIComponent(merchantOrderId)}`;
}

export function extractCashfreeError(error: unknown): { status?: number; code?: string; type?: string; networkCode?: string } {
    if (!error || typeof error !== 'object') return {};
    const axiosLike = error as {
        code?: string;
        response?: { status?: number; data?: { code?: string; type?: string } };
    };
    return {
        status: typeof axiosLike.response?.status === 'number' ? axiosLike.response.status : undefined,
        code: typeof axiosLike.response?.data?.code === 'string' ? axiosLike.response.data.code : undefined,
        type: typeof axiosLike.response?.data?.type === 'string' ? axiosLike.response.data.type : undefined,
        networkCode: typeof axiosLike.code === 'string' && !axiosLike.response?.status ? axiosLike.code : undefined,
    };
}

export async function createCashfreeOrder(params: {
    merchantOrderId: string;
    amountInPaise: number;
    customerId: string;
    customerEmail: string;
    customerPhone: string;
    customerName?: string | null;
    itemType: 'material' | 'package';
    itemId: string;
    returnUrl: string;
}): Promise<OrderEntity> {
    const client = getCashfreeClient();
    const notifyUrl = optionalHttpsUrl(process.env.CASHFREE_NOTIFY_URL);
    const orderMeta: { return_url: string; notify_url?: string } = {
        return_url: params.returnUrl,
    };
    if (notifyUrl) {
        orderMeta.notify_url = notifyUrl;
    }

    const request: CreateOrderRequest = {
        order_id: params.merchantOrderId,
        order_amount: paiseToRupees(params.amountInPaise),
        order_currency: 'INR',
        customer_details: {
            customer_id: params.customerId.slice(0, 50),
            customer_email: params.customerEmail,
            customer_phone: params.customerPhone,
            customer_name: (params.customerName || 'Student').slice(0, 100),
        },
        order_meta: orderMeta,
        order_tags: {
            itemType: params.itemType,
            itemId: params.itemId.slice(0, 250),
        },
    };

    // Pass merchantOrderId as x-idempotency-key to prevent duplicate remote orders
    const response = await client.PGCreateOrder(request, undefined, params.merchantOrderId);
    const data = response?.data;
    if (!data?.payment_session_id || !data.order_id) {
        throw new Error('Cashfree did not return a valid payment session');
    }
    return data;
}

export async function fetchCashfreeOrder(orderId: string): Promise<OrderEntity> {
    const client = getCashfreeClient();
    const response = await client.PGFetchOrder(orderId);
    return response.data;
}

export async function fetchCashfreeOrderPayments(orderId: string): Promise<PaymentEntity[]> {
    const client = getCashfreeClient();
    const response = await client.PGOrderFetchPayments(orderId);
    return Array.isArray(response.data) ? response.data : [];
}

export async function fetchCashfreeRefund(orderId: string, refundId: string): Promise<RefundEntity> {
    const client = getCashfreeClient();
    const response = await client.PGOrderFetchRefund(orderId, refundId);
    return response.data;
}

export function verifyCashfreeWebhookSignature(
    signature: string | undefined,
    rawBody: string,
    timestamp: string | undefined
): PGWebhookEvent {
    const config = getCashfreeConfig();
    if (!config) {
        throw new Error('Cashfree webhook credentials are not configured');
    }
    if (!signature?.trim() || !timestamp?.trim() || !rawBody) {
        throw new Error('Missing webhook signature headers or body');
    }

    // Constant-time comparison before delegating event parsing to the official SDK
    const expected = crypto
        .createHmac('sha256', config.secretKey)
        .update(`${timestamp}${rawBody}`)
        .digest('base64');
    const expectedBuf = Buffer.from(expected, 'utf8');
    const receivedBuf = Buffer.from(signature.trim(), 'utf8');
    if (expectedBuf.length !== receivedBuf.length || !crypto.timingSafeEqual(expectedBuf, receivedBuf)) {
        throw new Error('Invalid webhook signature');
    }

    const client = getCashfreeClient();
    return client.PGVerifyWebhookSignature(signature.trim(), rawBody, timestamp);
}

export function sanitizeCashfreePaymentDetails(order: OrderEntity, payments: PaymentEntity[]) {
    const attempts = payments.map((payment) => ({
        cfPaymentId: payment.cf_payment_id != null ? String(payment.cf_payment_id) : null,
        paymentGroup: payment.payment_group || null,
        status: payment.payment_status || null,
        amount: typeof payment.payment_amount === 'number' ? payment.payment_amount : null,
        currency: payment.payment_currency || null,
        paymentTime: payment.payment_time || null,
        completionTime: payment.payment_completion_time || null,
        errorCode: payment.error_details?.error_code || null,
        errorReason: payment.error_details?.error_reason || null,
    }));

    return {
        cfOrderId: order.cf_order_id != null ? String(order.cf_order_id) : null,
        orderId: order.order_id || null,
        orderStatus: order.order_status || null,
        amount: typeof order.order_amount === 'number' ? order.order_amount : null,
        currency: order.order_currency || null,
        expiryTime: order.order_expiry_time || null,
        attempts,
    };
}
