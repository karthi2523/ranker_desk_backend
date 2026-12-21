import type { Order, Prisma } from '@prisma/client';
import type { Request, Response } from 'express';
import prisma from '../utils/prisma';
import type { AuthRequest } from '../middleware/auth';
import { handleKnownError } from '../middleware/errors';
import { notifyOrder } from '../services/notifications';
import {
    buildReturnUrl,
    createCashfreeOrder,
    extractCashfreeError,
    fetchCashfreeOrder,
    fetchCashfreeOrderPayments,
    fetchCashfreeRefund,
    generateMerchantOrderId,
    getCashfreeConfig,
    isCashfreeConfigured,
    isCashfreeWebhookConfigured,
    normalizeCustomerPhone,
    rupeesToPaise,
    sanitizeCashfreePaymentDetails,
    verifyCashfreeWebhookSignature,
} from '../utils/cashfree';

type ItemFilter = { materialId: string; packageId?: undefined } | { packageId: string; materialId?: undefined };

type CreateOrderResult =
    | {
        ok: true;
        merchantOrderId: string;
        paymentSessionId: string;
        cfOrderId: string | null;
        currency: 'INR';
        amount: number;
        amountInPaise: number;
        environment: 'SANDBOX' | 'PRODUCTION';
    }
    | { ok: false; status: number; body: Record<string, unknown> };

type SyncStatus = 'COMPLETED' | 'PENDING' | 'FAILED' | 'CANCELLED' | 'EXPIRED' | 'REFUNDED' | 'MISMATCH';

interface SyncResult {
    status: SyncStatus;
    message: string;
    order: Order;
    transitioned: boolean;
}

const inFlightCreateOrders = new Map<string, Promise<CreateOrderResult>>();

function getItemFilter(body: Record<string, unknown>): ItemFilter | null {
    const materialId = typeof body.materialId === 'string' && body.materialId.trim() ? body.materialId.trim() : undefined;
    const packageId = typeof body.packageId === 'string' && body.packageId.trim() ? body.packageId.trim() : undefined;
    if (Boolean(materialId) === Boolean(packageId)) return null;
    return materialId ? { materialId } : { packageId: packageId! };
}

function getItemSummary(order: Pick<Order, 'materialId' | 'packageId'>, title?: string) {
    if (order.materialId) {
        return { id: order.materialId, type: 'material' as const, title: title || 'Study Material' };
    }
    return { id: order.packageId || '', type: 'package' as const, title: title || 'Study Package' };
}

function expectedAmountInPaise(order: Pick<Order, 'amount' | 'amountInPaise'>): number {
    return typeof order.amountInPaise === 'number' && order.amountInPaise > 0
        ? order.amountInPaise
        : rupeesToPaise(order.amount);
}

async function resolveItemTitle(order: Pick<Order, 'materialId' | 'packageId'>): Promise<string> {
    if (order.materialId) {
        const material = await prisma.material.findUnique({ where: { id: order.materialId }, select: { title: true } });
        return material?.title || 'Study Material';
    }
    if (order.packageId) {
        const pkg = await prisma.package.findUnique({ where: { id: order.packageId }, select: { title: true } });
        return pkg?.title || 'Study Package';
    }
    return 'Purchase';
}

async function dispatchInvoice(order: Order): Promise<void> {
    try {
        const itemTitle = await resolveItemTitle(order);
        const user = await prisma.user.findUnique({
            where: { id: order.userId },
            select: { email: true, name: true },
        });
        if (user?.email) {
            const { sendInvoiceEmail } = require('../utils/email');
            Promise.resolve(
                sendInvoiceEmail(user.email, user.name || 'Student', order.id, itemTitle, order.amount, order.createdAt)
            ).catch(() => console.error('Invoice email dispatch failed'));
        }
    } catch {
        console.error('Invoice dispatch failed');
    }
}

function storedResult(order: Order, transitioned = false): SyncResult {
    const messages = {
        COMPLETED: 'Payment verified and order confirmed.',
        CANCELLED: 'Payment was cancelled.',
        EXPIRED: 'Payment session expired.',
        FAILED: 'Payment failed.',
        REFUNDED: 'Payment refunded.',
        PENDING: 'Payment is pending confirmation from Cashfree.',
    };
    const status = order.status as keyof typeof messages;
    if (!Object.prototype.hasOwnProperty.call(messages, status)) {
        throw new Error('Unexpected payment state');
    }
    return { status, message: messages[status], order, transitioned };
}

function presentOrderForClient(order: Order) {
    // Strip internal payment session token from order status/verify responses
    const { paymentSessionId: _session, ...safeOrder } = order;
    return safeOrder;
}

function parseTimestamp(value: string | null | undefined): number {
    if (!value) return 0;
    const ms = Date.parse(value);
    return Number.isFinite(ms) ? ms : 0;
}

function safeToPaise(value: unknown): number {
    if (typeof value !== 'number' || !Number.isFinite(value)) return -1;
    try {
        return rupeesToPaise(value);
    } catch {
        return -1;
    }
}

function sendSyncResponse(res: Response, result: SyncResult, itemTitle: string) {
    const item = getItemSummary(result.order, itemTitle);
    const order = presentOrderForClient(result.order);

    if (result.status === 'COMPLETED') {
        return res.status(200).json({ status: 'COMPLETED', message: result.message, order, item });
    }
    if (result.status === 'PENDING') {
        return res.status(202).json({ status: 'PENDING', message: result.message, order, item });
    }
    if (result.status === 'MISMATCH') {
        return res.status(409).json({ status: 'FAILED', message: result.message, order, item });
    }
    return res.status(200).json({ status: result.status, message: result.message, order, item });
}

export async function syncCashfreeOrder(dbOrder: Order): Promise<SyncResult> {
    // Preserve historical PhonePe, Razorpay, and Free orders untouched
    if (dbOrder.provider !== 'CASHFREE') {
        return storedResult(dbOrder);
    }
    if (!dbOrder.merchantOrderId) {
        throw new Error('Invalid payment reference');
    }
    // Terminal states are immutable for ordinary verification
    if (dbOrder.status !== 'PENDING') {
        return storedResult(dbOrder);
    }

    const [remoteOrder, remotePayments] = await Promise.all([
        fetchCashfreeOrder(dbOrder.merchantOrderId),
        fetchCashfreeOrderPayments(dbOrder.merchantOrderId),
    ]);

    const sanitized = sanitizeCashfreePaymentDetails(remoteOrder, remotePayments);
    const expected = expectedAmountInPaise(dbOrder);
    const remoteOrderId = remoteOrder.order_id;
    const remoteCfOrderId = remoteOrder.cf_order_id != null ? String(remoteOrder.cf_order_id) : '';
    const remoteOrderStatus = (remoteOrder.order_status || '').toUpperCase();
    const remoteCurrency = (remoteOrder.order_currency || '').toUpperCase();
    const remoteAmountPaise = safeToPaise(remoteOrder.order_amount);

    const sortedAttempts = [...sanitized.attempts].sort(
        (a, b) =>
            (parseTimestamp(b.completionTime) || parseTimestamp(b.paymentTime)) -
            (parseTimestamp(a.completionTime) || parseTimestamp(a.paymentTime))
    );
    const validSuccesses = sortedAttempts.filter((attempt) => {
        const paymentCurrency = (attempt.currency || '').toUpperCase();
        return (
            (attempt.status || '').toUpperCase() === 'SUCCESS' &&
            Boolean(attempt.cfPaymentId?.trim()) &&
            paymentCurrency === 'INR' &&
            safeToPaise(attempt.amount) === expected
        );
    });
    const successAttempt = validSuccesses[0];

    const rawSuccesses = remotePayments.filter(
        (payment) => (payment.payment_status || '').toUpperCase() === 'SUCCESS'
    );
    const hasForeignOrBadSuccess = rawSuccesses.some(
        (payment) =>
            (payment.order_id && payment.order_id !== dbOrder.merchantOrderId) ||
            (payment.payment_currency || '').toUpperCase() !== 'INR' ||
            safeToPaise(payment.payment_amount) !== expected ||
            payment.cf_payment_id == null ||
            !String(payment.cf_payment_id).trim()
    );

    const invalid =
        !remoteOrderId ||
        remoteOrderId !== dbOrder.merchantOrderId ||
        !remoteCfOrderId ||
        (Boolean(dbOrder.providerOrderId) && remoteCfOrderId !== dbOrder.providerOrderId) ||
        remoteCurrency !== 'INR' ||
        dbOrder.currency !== 'INR' ||
        expected <= 0 ||
        expected !== rupeesToPaise(dbOrder.amount) ||
        remoteAmountPaise !== expected ||
        hasForeignOrBadSuccess ||
        (remoteOrderStatus === 'PAID' && validSuccesses.length !== 1);

    // Incomplete or inconsistent evidence is not proof of failure — keep the reservation
    if (invalid) {
        return {
            status: 'MISMATCH',
            message: 'Payment details do not match the order.',
            order: dbOrder,
            transitioned: false,
        };
    }

    let status: 'COMPLETED' | 'PENDING' | 'FAILED' | 'CANCELLED' | 'EXPIRED' = 'PENDING';
    if (remoteOrderStatus === 'PAID') {
        status = 'COMPLETED';
    } else if (remoteOrderStatus === 'EXPIRED') {
        status = 'EXPIRED';
    } else if (remoteOrderStatus === 'TERMINATED') {
        status = 'CANCELLED';
    } else if (remoteOrderStatus === 'ACTIVE') {
        const hasPendingAttempt = sortedAttempts.some(
            (attempt) => (attempt.status || '').toUpperCase() === 'PENDING'
        );
        if (hasPendingAttempt) {
            status = 'PENDING';
        } else {
            const latestStatus = (sortedAttempts[0]?.status || '').toUpperCase();
            if (latestStatus === 'USER_DROPPED' || latestStatus === 'CANCELLED') {
                status = 'CANCELLED';
            } else if (latestStatus === 'FAILED' || latestStatus === 'VOID') {
                status = 'FAILED';
            } else {
                status = 'PENDING';
            }
        }
    }

    const data: Prisma.OrderUpdateManyMutationInput = {
        status,
        providerOrderId: remoteCfOrderId,
        paymentDetails: sanitized,
    };
    if (status === 'COMPLETED' && successAttempt?.cfPaymentId) {
        data.providerPaymentId = successAttempt.cfPaymentId;
        data.paymentMode = successAttempt.paymentGroup || undefined;
    } else if (status !== 'PENDING' && sortedAttempts[0]?.cfPaymentId) {
        data.providerPaymentId = sortedAttempts[0].cfPaymentId;
        data.paymentMode = sortedAttempts[0].paymentGroup || undefined;
    }

    // Only the first terminal transition wins, including across concurrent workers/webhooks
    const { order, transitioned } = await prisma.$transaction(async (tx) => {
        const update = await tx.order.updateMany({
            where: {
                id: dbOrder.id,
                status: 'PENDING',
                provider: 'CASHFREE',
                merchantOrderId: dbOrder.merchantOrderId,
                providerOrderId: dbOrder.providerOrderId,
            },
            data,
        });
        const current = await tx.order.findUniqueOrThrow({ where: { id: dbOrder.id } });
        if (update.count === 1 && current.status !== 'PENDING') {
            await notifyOrder(tx, current);
        }
        return {
            order: current,
            transitioned: update.count === 1 && current.status === 'COMPLETED',
        };
    });

    if (transitioned) {
        await dispatchInvoice(order);
    }
    return storedResult(order, transitioned);
}

async function createOrderForCashfree(userId: string, filter: ItemFilter): Promise<CreateOrderResult> {
    const config = getCashfreeConfig();
    if (!config) {
        return { ok: false, status: 503, body: { message: 'Payments unavailable' } };
    }

    const user = await prisma.user.findUnique({
        where: { id: userId },
        select: { id: true, email: true, name: true, phone: true },
    });
    if (!user) {
        return { ok: false, status: 401, body: { message: 'Unauthorized' } };
    }

    const customerPhone = normalizeCustomerPhone(user.phone, config.envName);
    if (!customerPhone) {
        return {
            ok: false,
            status: 400,
            body: { message: 'Please add a valid 10-digit phone number in your profile before paying.' },
        };
    }

    let itemPrice = 0;
    let itemType: 'material' | 'package';
    let itemId: string;

    if (filter.materialId) {
        const material = await prisma.material.findUnique({ where: { id: filter.materialId } });
        if (!material || !material.isActive) {
            return { ok: false, status: 404, body: { message: 'Material not found' } };
        }
        itemPrice = material.price;
        itemType = 'material';
        itemId = material.id;
    } else {
        const pkg = await prisma.package.findUnique({ where: { id: filter.packageId } });
        if (!pkg || !pkg.isActive || pkg.visibility !== 'PUBLIC') {
            return { ok: false, status: 404, body: { message: 'Package not found' } };
        }
        itemPrice = pkg.price;
        itemType = 'package';
        itemId = pkg.id;
    }

    const alreadyPurchased = await prisma.order.findFirst({
        where: { userId, ...filter, status: 'COMPLETED' },
    });
    if (alreadyPurchased) {
        return {
            ok: false,
            status: 409,
            body: {
                message: itemType === 'package' ? 'Package already purchased' : 'Material already purchased',
                status: 'COMPLETED',
            },
        };
    }

    let amountInPaise: number;
    try {
        amountInPaise = rupeesToPaise(itemPrice);
    } catch {
        return { ok: false, status: 400, body: { message: 'Invalid paid order amount' } };
    }
    if (amountInPaise === 0) {
        return {
            ok: false,
            status: 400,
            body: { message: 'This item is free. Complete the order directly without payment.' },
        };
    }
    if (amountInPaise < 100) {
        return { ok: false, status: 400, body: { message: 'Minimum payable amount is ₹1.00' } };
    }

    // Reconcile any existing PENDING order first to prevent duplicate charges/access
    const existingPending = await prisma.order.findFirst({
        where: { userId, ...filter, status: 'PENDING' },
        orderBy: { createdAt: 'desc' },
    });

    if (existingPending) {
        if (existingPending.provider === 'CASHFREE' && existingPending.merchantOrderId) {
            try {
                const synced = await syncCashfreeOrder(existingPending);
                if (synced.status === 'COMPLETED') {
                    return {
                        ok: false,
                        status: 409,
                        body: {
                            message: itemType === 'package' ? 'Package already purchased' : 'Material already purchased',
                            status: 'COMPLETED',
                        },
                    };
                }
                if (synced.status === 'PENDING' || synced.status === 'MISMATCH') {
                    return {
                        ok: false,
                        status: 409,
                        body: {
                            status: 'PENDING',
                            merchantOrderId: existingPending.merchantOrderId,
                            message: 'An existing checkout is still pending.',
                        },
                    };
                }
            } catch (error) {
                const cfErr = extractCashfreeError(error);
                console.error(
                    `[Cashfree] Pending order sync error (${cfErr.status || cfErr.networkCode || 'unknown'}): ${cfErr.code || cfErr.type || 'unknown'}`
                );
                return {
                    ok: false,
                    status: 502,
                    body: { message: 'Previous checkout could not be verified. Try again later.' },
                };
            }
        } else {
            return {
                ok: false,
                status: 409,
                body: {
                    status: 'PENDING',
                    merchantOrderId: existingPending.merchantOrderId || existingPending.id,
                    message: 'An existing checkout is still pending.',
                },
            };
        }
    }

    const merchantOrderId = generateMerchantOrderId();

    // Recheck under a per-buyer database lock. Never hold the transaction during network calls.
    const dbOrder = await prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${userId} FOR UPDATE`;
        const existing = await tx.order.findFirst({
            where: { userId, ...filter, status: { in: ['COMPLETED', 'PENDING'] } },
        });
        if (existing) return null;

        const current = filter.materialId
            ? await tx.material.findFirst({ where: { id: itemId, isActive: true } })
            : await tx.package.findFirst({ where: { id: itemId, isActive: true, visibility: 'PUBLIC' } });
        if (!current || current.price !== itemPrice) return null;

        return tx.order.create({
            data: {
                userId,
                ...filter,
                provider: 'CASHFREE',
                merchantOrderId,
                currency: 'INR',
                amount: amountInPaise / 100,
                amountInPaise,
                status: 'PENDING',
            },
        });
    });

    if (!dbOrder) {
        return { ok: false, status: 409, body: { message: 'Checkout or item has changed. Refresh and retry.' } };
    }

    const returnUrl = buildReturnUrl(merchantOrderId);

    try {
        const cfOrder = await createCashfreeOrder({
            merchantOrderId,
            amountInPaise,
            customerId: user.id,
            customerEmail: user.email,
            customerPhone,
            customerName: user.name,
            itemType,
            itemId,
            returnUrl,
        });

        const cfOrderId = cfOrder.cf_order_id != null ? String(cfOrder.cf_order_id) : null;
        await prisma.order.updateMany({
            where: { id: dbOrder.id, status: 'PENDING', provider: 'CASHFREE' },
            data: {
                providerOrderId: cfOrderId || undefined,
                paymentSessionId: cfOrder.payment_session_id,
                paymentDetails: {
                    cfOrderId,
                    orderId: cfOrder.order_id || merchantOrderId,
                    orderStatus: cfOrder.order_status || 'ACTIVE',
                    expiryTime: cfOrder.order_expiry_time || null,
                },
            },
        });

        return {
            ok: true,
            merchantOrderId,
            paymentSessionId: cfOrder.payment_session_id!,
            cfOrderId,
            currency: 'INR',
            amount: amountInPaise / 100,
            amountInPaise,
            environment: config.envName,
        };
    } catch (error) {
        const cfErr = extractCashfreeError(error);
        console.error(
            `[Cashfree] Create order failed (${cfErr.status || cfErr.networkCode || 'unknown'}): ${cfErr.code || cfErr.type || 'unknown'}`
        );
        // Retain the PENDING reservation because an ambiguous failure does not prove rejection
        return {
            ok: false,
            status: 502,
            body: {
                merchantOrderId,
                status: 'PENDING',
                message: 'Checkout could not be confirmed. Check this order before retrying.',
            },
        };
    }
}

/**
 * POST /api/payment/create-order
 * Creates a Cashfree PG order from the authoritative database price (INR).
 * Returns { merchantOrderId, paymentSessionId, cfOrderId, currency, amount, amountInPaise, environment }.
 */
export const createPaymentOrder = async (req: AuthRequest, res: Response) => {
    try {
        if (!isCashfreeConfigured()) {
            return res.status(503).json({ message: 'Payments unavailable' });
        }

        const userId = req.user?.userId;
        if (!userId) return res.status(401).json({ message: 'Unauthorized' });

        const filter = getItemFilter(req.body || {});
        if (!filter) {
            return res.status(400).json({ message: 'Provide either materialId or packageId' });
        }

        const lockKey = `${userId}:${filter.materialId ? `m:${filter.materialId}` : `p:${filter.packageId}`}`;
        let promise = inFlightCreateOrders.get(lockKey);
        if (!promise) {
            promise = createOrderForCashfree(userId, filter).finally(() => {
                inFlightCreateOrders.delete(lockKey);
            });
            inFlightCreateOrders.set(lockKey, promise);
        }

        const result = await promise;
        if (!result.ok) {
            return res.status(result.status).json(result.body);
        }

        return res.status(200).json({
            merchantOrderId: result.merchantOrderId,
            paymentSessionId: result.paymentSessionId,
            cfOrderId: result.cfOrderId,
            currency: result.currency,
            amount: result.amount,
            amountInPaise: result.amountInPaise,
            environment: result.environment,
        });
    } catch (error) {
        const cfErr = extractCashfreeError(error);
        if (cfErr.status || cfErr.code) {
            console.error(`[Cashfree] Create order error (${cfErr.status || 'unknown'}): ${cfErr.code || cfErr.type || 'unknown'}`);
            return res.status(502).json({ message: 'Failed to initiate Cashfree payment. Please try again.' });
        }
        if (handleKnownError(error, res)) return;
        return res.status(500).json({ message: 'Failed to initiate payment' });
    }
};

/**
 * POST /api/payment/verify
 * Verifies payment status server-to-server for the authenticated owner.
 * Preserves legacy PhonePe/Razorpay/Free orders by returning their stored status.
 */
export const verifyPayment = async (req: AuthRequest, res: Response) => {
    try {
        const userId = req.user?.userId;
        if (!userId) return res.status(401).json({ message: 'Unauthorized' });

        const merchantOrderId =
            typeof req.body?.merchantOrderId === 'string' && req.body.merchantOrderId.trim()
                ? req.body.merchantOrderId.trim()
                : undefined;
        const filter = getItemFilter(req.body || {});

        if (!merchantOrderId && !filter) {
            return res.status(400).json({ message: 'Provide merchantOrderId, materialId, or packageId' });
        }

        const dbOrder = await prisma.order.findFirst({
            where: {
                userId,
                ...(merchantOrderId ? { merchantOrderId } : {}),
                ...filter,
            },
            orderBy: { createdAt: 'desc' },
        });

        if (!dbOrder) {
            return res.status(404).json({ status: 'NOT_FOUND', message: 'Payment order not found.' });
        }

        if (dbOrder.provider === 'CASHFREE' && dbOrder.status === 'PENDING' && !isCashfreeConfigured()) {
            return res.status(503).json({ message: 'Payments unavailable' });
        }

        const itemTitle = await resolveItemTitle(dbOrder);
        const result = await syncCashfreeOrder(dbOrder);
        return sendSyncResponse(res, result, itemTitle);
    } catch (error) {
        const cfErr = extractCashfreeError(error);
        if (cfErr.status || cfErr.code) {
            console.error(`[Cashfree] Verify error (${cfErr.status || 'unknown'}): ${cfErr.code || cfErr.type || 'unknown'}`);
            return res.status(502).json({
                message: 'Unable to verify payment status with Cashfree right now. Please try again shortly.',
            });
        }
        if (handleKnownError(error, res)) return;
        return res.status(500).json({ message: 'Payment verification failed on server' });
    }
};

/**
 * GET /api/payment/status/:merchantOrderId
 * Checks payment status for an authenticated user's own order.
 */
export const getPaymentStatus = async (req: AuthRequest, res: Response) => {
    try {
        const userId = req.user?.userId;
        if (!userId) return res.status(401).json({ message: 'Unauthorized' });

        const merchantOrderId = String(req.params.merchantOrderId || '').trim();
        if (!/^[a-zA-Z0-9_-]{4,63}$/.test(merchantOrderId)) {
            return res.status(400).json({ message: 'Invalid merchantOrderId' });
        }

        const dbOrder = await prisma.order.findFirst({
            where: { userId, merchantOrderId },
        });
        if (!dbOrder) {
            return res.status(404).json({ status: 'NOT_FOUND', message: 'Payment order not found.' });
        }

        if (dbOrder.provider === 'CASHFREE' && dbOrder.status === 'PENDING' && !isCashfreeConfigured()) {
            return res.status(503).json({ message: 'Payments unavailable' });
        }

        const itemTitle = await resolveItemTitle(dbOrder);
        const result = await syncCashfreeOrder(dbOrder);
        return sendSyncResponse(res, result, itemTitle);
    } catch (error) {
        const cfErr = extractCashfreeError(error);
        if (cfErr.status || cfErr.code) {
            console.error(`[Cashfree] Status check error (${cfErr.status || 'unknown'}): ${cfErr.code || cfErr.type || 'unknown'}`);
            return res.status(502).json({
                message: 'Unable to check payment status right now. Please try again shortly.',
            });
        }
        if (handleKnownError(error, res)) return;
        return res.status(500).json({ message: 'Payment status check failed on server' });
    }
};

/**
 * POST /api/payment/reconcile
 * Server-to-server reconciliation using the high-entropy merchantOrderId (RD_<32 hex>).
 * Never exposes order, user, product, amount, or payment details.
 */
export const reconcilePayment = async (req: Request, res: Response) => {
    try {
        const merchantOrderId = typeof req.body?.merchantOrderId === 'string'
            ? req.body.merchantOrderId.trim()
            : '';

        if (!/^RD_[a-f0-9]{32}$/.test(merchantOrderId)) {
            return res.status(400).json({ status: 'INVALID' });
        }

        const dbOrder = await prisma.order.findFirst({
            where: { merchantOrderId },
        });

        if (!dbOrder) {
            return res.status(200).json({ status: 'UNKNOWN' });
        }

        if (dbOrder.provider === 'CASHFREE' && dbOrder.status === 'PENDING' && !isCashfreeConfigured()) {
            return res.status(503).json({ status: 'UNAVAILABLE' });
        }

        const result = await syncCashfreeOrder(dbOrder);
        return res.status(200).json({ status: result.status === 'MISMATCH' ? 'FAILED' : result.status });
    } catch (error) {
        const cfErr = extractCashfreeError(error);
        if (cfErr.status || cfErr.code) {
            console.error(`[Cashfree] Reconcile error (${cfErr.status || 'unknown'}): ${cfErr.code || cfErr.type || 'unknown'}`);
            return res.status(502).json({ status: 'PENDING' });
        }
        return res.status(500).json({ status: 'PENDING' });
    }
};

/**
 * POST /api/payment/webhook
 * Verified Cashfree S2S webhook endpoint using raw request body HMAC-SHA256 validation.
 * Reconciles payments and full refunds authoritatively via Cashfree APIs.
 */
export const handleCashfreeWebhook = async (req: Request, res: Response) => {
    try {
        if (!isCashfreeWebhookConfigured()) {
            return res.status(503).json({ message: 'Cashfree webhook credentials not configured' });
        }

        const rawBody = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : '';
        const signature = req.header('x-webhook-signature');
        const timestamp = req.header('x-webhook-timestamp');

        let event;
        try {
            event = verifyCashfreeWebhookSignature(signature, rawBody, timestamp);
        } catch {
            return res.status(401).json({ message: 'Invalid webhook signature' });
        }

        const data = event?.object?.data;
        if (!data || data.test_object) {
            return res.status(200).json({ received: true, ignored: true });
        }

        // Full refund webhook handling
        const refundOrderId = data.refund?.order_id;
        const refundId = data.refund?.refund_id;
        if (typeof refundOrderId === 'string' && typeof refundId === 'string') {
            const order = await prisma.order.findFirst({
                where: { provider: 'CASHFREE', merchantOrderId: refundOrderId },
            });
            if (!order || order.status === 'REFUNDED') {
                return res.status(200).json({ received: true, ignored: true });
            }

            const remoteRefund = await fetchCashfreeRefund(refundOrderId, refundId);
            if (
                remoteRefund.refund_id !== refundId ||
                remoteRefund.order_id !== order.merchantOrderId ||
                (remoteRefund.refund_currency || '').toUpperCase() !== 'INR' ||
                (remoteRefund.refund_status || '').toUpperCase() !== 'SUCCESS' ||
                safeToPaise(remoteRefund.refund_amount) !== expectedAmountInPaise(order)
            ) {
                return res.status(200).json({ received: true, ignored: true });
            }

            const changed = await prisma.$transaction(async (tx) => {
                const updated = await tx.order.updateMany({
                    where: { id: order.id, provider: 'CASHFREE', status: { in: ['PENDING', 'COMPLETED'] } },
                    data: { status: 'REFUNDED' },
                });
                if (updated.count === 1) {
                    await notifyOrder(tx, { ...order, status: 'REFUNDED' });
                }
                return updated.count;
            });

            return res.status(200).json(changed ? { received: true, status: 'REFUNDED' } : { received: true, ignored: true });
        }

        // Payment/order webhook handling
        const merchantOrderId = data.order?.order_id;
        if (!merchantOrderId || typeof merchantOrderId !== 'string') {
            return res.status(200).json({ received: true, ignored: true });
        }

        const dbOrder = await prisma.order.findFirst({
            where: { provider: 'CASHFREE', merchantOrderId },
        });
        if (!dbOrder) {
            return res.status(200).json({ received: true, ignored: true });
        }

        const result = await syncCashfreeOrder(dbOrder);
        return res.status(200).json({ received: true, status: result.status });
    } catch (error) {
        const cfErr = extractCashfreeError(error);
        if (cfErr.status || cfErr.code) {
            console.error(`[Cashfree] Webhook sync error (${cfErr.status || 'unknown'}): ${cfErr.code || cfErr.type || 'unknown'}`);
            return res.status(502).json({ message: 'Webhook processing temporarily unavailable' });
        }
        if (handleKnownError(error, res)) return;
        return res.status(500).json({ message: 'Webhook processing failed' });
    }
};
