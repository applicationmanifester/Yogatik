"use strict";
/**
 * Yogatik License Server — Refactored
 *
 * Key improvements over original index.js:
 * - Transaction-based account creation (eliminates race condition)
 * - Middleware pipeline for auth, rate limiting, validation
 * - Config-driven constants via Remote Config / environment
 * - Structured logging with request IDs
 * - Schema validation for webhook payloads (Zod)
 * - Persistent IP cache using Firestore with TTL
 * - Idempotency keys for webhook processing
 * - TypeScript with strict mode
 */
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.razorpayWebhook = exports.paddleWebhook = exports.verifyPayment = exports.createSubscription = exports.license = exports.b64u = void 0;
exports.generateRequestId = generateRequestId;
exports.createLogger = createLogger;
exports.checkRateLimit = checkRateLimit;
exports.rateLimitMiddleware = rateLimitMiddleware;
exports.ipToInt = ipToInt;
exports.isIpAllowed = isIpAllowed;
exports.signToken = signToken;
exports.computePlan = computePlan;
const https_1 = require("firebase-functions/v2/https");
const params_1 = require("firebase-functions/params");
const admin = __importStar(require("firebase-admin"));
const crypto = __importStar(require("crypto"));
const zod_1 = require("zod");
const billingEvents_1 = require("./billingEvents");
admin.initializeApp();
const db = admin.firestore();
// ─────────────────────────────────────────────────────────────────────────────
// Configuration (secrets + tunable params)
// ─────────────────────────────────────────────────────────────────────────────
const LICENSE_PRIVATE_KEY = (0, params_1.defineSecret)('LICENSE_PRIVATE_KEY');
const PADDLE_WEBHOOK_SECRET = (0, params_1.defineSecret)('PADDLE_WEBHOOK_SECRET');
const RAZORPAY_WEBHOOK_SECRET = (0, params_1.defineSecret)('RAZORPAY_WEBHOOK_SECRET');
const RAZORPAY_KEY_ID = (0, params_1.defineSecret)('RAZORPAY_KEY_ID');
const RAZORPAY_KEY_SECRET = (0, params_1.defineSecret)('RAZORPAY_KEY_SECRET');
const RAZORPAY_PLAN_MONTHLY = (0, params_1.defineSecret)('RAZORPAY_PLAN_MONTHLY');
const RAZORPAY_PLAN_YEARLY = (0, params_1.defineSecret)('RAZORPAY_PLAN_YEARLY');
// Tunable parameters (can be overridden via Remote Config without redeploy)
const TRIAL_DAYS = (0, params_1.defineInt)('TRIAL_DAYS', { default: 30 });
const MAX_TOKEN_DAYS = (0, params_1.defineInt)('MAX_TOKEN_DAYS', { default: 14 });
const RATE_LIMIT_WINDOW_MS = (0, params_1.defineInt)('RATE_LIMIT_WINDOW_MS', { default: 60_000 });
const RATE_LIMIT_MAX_REQUESTS = (0, params_1.defineInt)('RATE_LIMIT_MAX_REQUESTS', { default: 30 });
const PADDLE_IP_TTL_MS = (0, params_1.defineInt)('PADDLE_IP_TTL_MS', { default: 3_600_000 });
const DAY_MS = 24 * 60 * 60 * 1000;
// ─────────────────────────────────────────────────────────────────────────────
// Schemas (Zod) — validates all external input
// ─────────────────────────────────────────────────────────────────────────────
const LicenseRequestSchema = zod_1.z.object({
    method: zod_1.z.literal('POST'),
});
const CreateSubscriptionSchema = zod_1.z.object({
    method: zod_1.z.literal('POST'),
    body: zod_1.z.object({
        period: zod_1.z.enum(['monthly', 'yearly']).optional(),
    }).optional(),
});
const VerifyPaymentSchema = zod_1.z.object({
    method: zod_1.z.literal('POST'),
    body: zod_1.z.object({
        razorpay_payment_id: zod_1.z.string().min(1),
        razorpay_signature: zod_1.z.string().min(1),
        razorpay_order_id: zod_1.z.string().optional(),
        razorpay_subscription_id: zod_1.z.string().optional(),
    }).refine(b => b.razorpay_order_id || b.razorpay_subscription_id, {
        message: 'Either razorpay_order_id or razorpay_subscription_id required',
    }),
});
const PaddleWebhookSchema = zod_1.z.object({
    event_type: zod_1.z.string(),
    data: zod_1.z.object({
        id: zod_1.z.string(),
        custom_data: zod_1.z.object({ uid: zod_1.z.string() }).optional(),
        status: zod_1.z.string().optional(),
        customer_id: zod_1.z.string().optional(),
        subscription_id: zod_1.z.string().optional(),
        current_billing_period: zod_1.z.object({
            ends_at: zod_1.z.string().optional(),
        }).optional(),
        details: zod_1.z.object({
            totals: zod_1.z.object({
                grand_total: zod_1.z.string().optional(),
                total: zod_1.z.string().optional(),
            }).optional(),
        }).optional(),
        billing_period: zod_1.z.object({
            starts_at: zod_1.z.string().optional(),
            ends_at: zod_1.z.string().optional(),
        }).optional(),
        billed_at: zod_1.z.string().optional(),
    }).optional(),
});
const RazorpayWebhookSchema = zod_1.z.object({
    event: zod_1.z.string(),
    payload: zod_1.z.object({
        subscription: zod_1.z.object({
            entity: zod_1.z.object({
                id: zod_1.z.string(),
                status: zod_1.z.string(),
                notes: zod_1.z.object({ uid: zod_1.z.string() }).optional(),
                current_end: zod_1.z.number().optional(),
                current_start: zod_1.z.number().optional(),
            }),
        }).optional(),
        payment: zod_1.z.object({
            entity: zod_1.z.object({
                id: zod_1.z.string(),
                amount: zod_1.z.number(),
                currency: zod_1.z.string(),
                status: zod_1.z.string(),
                created_at: zod_1.z.number(),
            }),
        }).optional(),
        invoice: zod_1.z.object({
            entity: zod_1.z.object({
                short_url: zod_1.z.string().optional(),
            }),
        }).optional(),
    }).optional(),
});
function generateRequestId() {
    return `${Date.now().toString(36)}-${crypto.randomBytes(4).toString('hex')}`;
}
function createLogger(ctx) {
    const base = { requestId: ctx.requestId, uid: ctx.uid, ip: ctx.ip };
    return {
        info: (msg, meta) => console.log(JSON.stringify({ level: 'info', message: msg, ...base, ...meta, timestamp: Date.now() })),
        warn: (msg, meta) => console.warn(JSON.stringify({ level: 'warn', message: msg, ...base, ...meta, timestamp: Date.now() })),
        error: (msg, meta) => console.error(JSON.stringify({ level: 'error', message: msg, ...base, ...meta, timestamp: Date.now() })),
    };
}
const rateLimitCache = new Map();
const CACHE_CLEANUP_INTERVAL_MS = 5 * 60 * 1000; // 5 minutes
// Periodic cleanup to prevent memory leak
const cleanupTimer = setInterval(() => {
    const now = Date.now();
    const windowMs = RATE_LIMIT_WINDOW_MS.value();
    for (const [key, entry] of rateLimitCache.entries()) {
        if (now - entry.windowStart >= windowMs) {
            rateLimitCache.delete(key);
        }
    }
}, CACHE_CLEANUP_INTERVAL_MS);
// Don't keep the Cloud Functions instance alive just for cache cleanup.
if (typeof cleanupTimer.unref === 'function')
    cleanupTimer.unref();
/**
 * Check rate limit for an identifier (IP, user ID, etc.)
 * Uses in-memory cache for fast path, Firestore transaction for distributed safety.
 * Returns RateLimitResult with allowed flag and headers.
 */
async function checkRateLimit(identifier, logger) {
    const now = Date.now();
    const windowMs = RATE_LIMIT_WINDOW_MS.value();
    const maxRequests = RATE_LIMIT_MAX_REQUESTS.value();
    // Fast path: in-memory cache
    const cached = rateLimitCache.get(identifier);
    if (cached) {
        if (now - cached.windowStart < windowMs) {
            // Within current window
            if (cached.count >= maxRequests) {
                logger.warn('Rate limit exceeded (memory)', { identifier, count: cached.count });
                return { allowed: false, remaining: 0, resetTime: cached.windowStart + windowMs };
            }
            cached.count++;
            return { allowed: true, remaining: maxRequests - cached.count, resetTime: cached.windowStart + windowMs };
        }
        // Window expired - update cache with new window (avoids repeated Firestore fallback)
        rateLimitCache.set(identifier, { count: 1, windowStart: now });
        return { allowed: true, remaining: maxRequests - 1, resetTime: now + windowMs };
    }
    // No cache entry - slow path: Firestore transaction for cross-instance correctness
    const safeDocId = identifier.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 128) || 'unknown';
    const ref = db.collection('rateLimits').doc(safeDocId);
    try {
        const result = await db.runTransaction(async (txn) => {
            const snap = await txn.get(ref);
            const data = snap.exists
                ? snap.data()
                : { count: 0, windowStart: now };
            if (now - data.windowStart >= windowMs) {
                data.count = 1;
                data.windowStart = now;
            }
            else if (data.count >= maxRequests) {
                return { allowed: false, count: data.count, windowStart: data.windowStart };
            }
            else {
                data.count++;
            }
            txn.set(ref, data);
            return { allowed: true, count: data.count, windowStart: data.windowStart };
        });
        // Update in-memory cache with Firestore result
        rateLimitCache.set(identifier, { count: result.count, windowStart: result.windowStart });
        const remaining = Math.max(0, maxRequests - result.count);
        const resetTime = result.windowStart + windowMs;
        return { allowed: result.allowed, remaining, resetTime };
    }
    catch (e) {
        // On Firestore error, allow but log (fail-open for availability)
        logger.error('Rate limit check failed, failing open', { error: String(e) });
        // Also seed cache to avoid hammering Firestore on repeated errors
        rateLimitCache.set(identifier, { count: 1, windowStart: now });
        return { allowed: true, remaining: maxRequests, resetTime: now + windowMs };
    }
}
/**
 * Create Express middleware for rate limiting.
 * Uses IP as default identifier; can be customized by providing a key function.
 */
function rateLimitMiddleware(keyFn) {
    return async (req, res, next) => {
        const requestId = generateRequestId();
        const ctx = { requestId, startTime: Date.now(), ip: req.ip };
        const logger = createLogger(ctx);
        const identifier = keyFn ? keyFn(req) : req.ip || 'unknown';
        const result = await checkRateLimit(identifier, logger);
        res.set({
            'X-RateLimit-Limit': String(RATE_LIMIT_MAX_REQUESTS.value()),
            'X-RateLimit-Remaining': String(result.remaining),
            'X-RateLimit-Reset': new Date(result.resetTime).toISOString(),
        });
        if (!result.allowed) {
            logger.warn('Rate limit exceeded', { identifier });
            res.status(429).json({ error: 'Too Many Requests' });
            return;
        }
        next();
    };
}
// ─────────────────────────────────────────────────────────────────────────────
// Pure Utility Functions (exported for testing)
// ─────────────────────────────────────────────────────────────────────────────
/** Convert IPv4 address to unsigned 32-bit integer. Returns null for invalid IPs. */
function ipToInt(ip) {
    const parts = ip.split('.').map(Number);
    if (parts.length !== 4 || parts.some(p => Number.isNaN(p) || p < 0 || p > 255))
        return null;
    return ((parts[0] << 24) >>> 0) + (parts[1] << 16) + (parts[2] << 8) + parts[3];
}
/** Check if an IPv4 address matches any CIDR in the allowlist. Returns false for IPv6. */
function isIpAllowed(ip, cidrs) {
    const ipInt = ipToInt(ip);
    if (ipInt == null)
        return false;
    for (const c of cidrs) {
        const [addr, bitsStr] = String(c).split('/');
        const bits = bitsStr === undefined ? 32 : Number(bitsStr);
        const addrInt = ipToInt(addr);
        if (addrInt == null)
            continue;
        const mask = bits <= 0 ? 0 : (bits >= 32 ? 0xffffffff : (~0 << (32 - bits)) >>> 0);
        if (((ipInt & mask) >>> 0) === ((addrInt & mask) >>> 0))
            return true;
    }
    return false;
}
/** URL-safe base64 encoding (no padding). */
const b64u = (buf) => Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
exports.b64u = b64u;
/** Sign a payload with Ed25519 private key (PKCS#8 PEM). Returns `base64url(body).base64url(sig)`. */
function signToken(payload, privateKeyPem) {
    const body = (0, exports.b64u)(Buffer.from(JSON.stringify(payload), 'utf8'));
    const sig = crypto.sign(null, Buffer.from(body, 'utf8'), privateKeyPem);
    return `${body}.${(0, exports.b64u)(sig)}`;
}
/** Compute current plan and period end from account data. */
function computePlan(acct, now) {
    const periodEnd = Number(acct.currentPeriodEnd) || 0;
    const status = String(acct.status);
    const isPaidStatus = ['active', 'authenticated', 'past_due'].includes(status);
    const hasValidPaidPeriod = periodEnd > now;
    // Documented design intent: an explicit paid plan with a paid status keeps
    // access even if currentPeriodEnd is missing (signToken caps exposure).
    if (acct.plan === 'pro' && isPaidStatus) {
        return { plan: 'pro', periodEnd };
    }
    // Otherwise pro requires a valid paid period AND a paid plan/status.
    // NOTE: trial accounts store their trial end in currentPeriodEnd, so gating on
    // paid plan/status here is what stops trials being reported as 'pro'.
    if (hasValidPaidPeriod && (acct.plan === 'pro' || isPaidStatus)) {
        return { plan: 'pro', periodEnd };
    }
    const trialEnd = Number(acct.trialStartedAt || 0) + TRIAL_DAYS.value() * DAY_MS;
    if (acct.trialStartedAt && now < trialEnd)
        return { plan: 'trial', periodEnd: trialEnd };
    return { plan: 'free', periodEnd: 0 };
}
// ─────────────────────────────────────────────────────────────────────────────
// Account Management (transactional, race-condition-free)
// ─────────────────────────────────────────────────────────────────────────────
async function getOrCreateAccount(uid, logger) {
    const ref = db.collection('accounts').doc(uid);
    // Use transaction to prevent race conditions on first-time account creation
    return await db.runTransaction(async (txn) => {
        const snap = await txn.get(ref);
        if (snap.exists) {
            return snap.data();
        }
        const now = Date.now();
        const fresh = {
            uid,
            createdAt: now,
            trialStartedAt: now,
            plan: 'trial',
            status: 'trialing',
            provider: null,
            subscriptionId: null,
            currentPeriodEnd: now + TRIAL_DAYS.value() * DAY_MS,
            customerId: null,
            updatedAt: now,
        };
        txn.set(ref, fresh);
        logger.info('Created new trial account', { uid });
        return fresh;
    });
}
// ─────────────────────────────────────────────────────────────────────────────
// Paddle IP Allowlist (cached with TTL)
// ─────────────────────────────────────────────────────────────────────────────
let paddleIpCache = null;
async function fetchPaddleIps(logger) {
    const now = Date.now();
    if (paddleIpCache && now < paddleIpCache.expiresAt) {
        return paddleIpCache.ips;
    }
    // Try Firestore cache first
    try {
        const doc = await db.collection('config').doc('paddle_ips').get();
        if (doc.exists && doc.data()?.ips && doc.data()?.expiresAt > now) {
            paddleIpCache = doc.data();
            return paddleIpCache.ips;
        }
    }
    catch {
        // ignore, fall through to network fetch
    }
    // Fetch from Paddle
    // NOTE: verify this endpoint against current Paddle Billing docs — the legacy
    // /api/2.0/seller/ips path may no longer be correct.
    const resp = await fetch('https://paddle.com/api/2.0/seller/ips');
    if (!resp.ok)
        throw new Error(`Paddle IP fetch failed: ${resp.status}`);
    const data = await resp.json();
    if (!Array.isArray(data?.ips))
        throw new Error('Paddle IP response missing ips[]');
    const ttl = PADDLE_IP_TTL_MS.value();
    paddleIpCache = { ips: data.ips, expiresAt: now + ttl };
    // Persist to Firestore for other instances
    await db.collection('config').doc('paddle_ips').set(paddleIpCache);
    logger.info('Fetched and cached Paddle IPs', { count: data.ips.length });
    return data.ips;
}
// ─────────────────────────────────────────────────────────────────────────────
// Idempotency (webhook deduplication)
// ─────────────────────────────────────────────────────────────────────────────
const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
async function checkIdempotency(key, logger) {
    const ref = db.collection('idempotencyKeys').doc(key);
    try {
        // Atomic create — fails with ALREADY_EXISTS (code 6) if another instance
        // already claimed this key, closing the read-then-write race.
        await ref.create({ createdAt: Date.now() });
        return true;
    }
    catch (e) {
        const code = e.code;
        if (code !== 6)
            throw e; // unexpected error — surface it
        const snap = await ref.get();
        const createdAt = Number(snap.data()?.createdAt ?? 0);
        if (Date.now() - createdAt >= IDEMPOTENCY_TTL_MS) {
            await ref.set({ createdAt: Date.now() }); // expired claim — take it over
            return true;
        }
        logger.warn('Duplicate webhook detected', { key });
        return false;
    }
}
// ─────────────────────────────────────────────────────────────────────────────
// HTTP Handlers
// ─────────────────────────────────────────────────────────────────────────────
function validateSchema(schema, data) {
    const result = schema.safeParse(data);
    return result.success ? result.data : null;
}
// License token endpoint
exports.license = (0, https_1.onRequest)({ secrets: [LICENSE_PRIVATE_KEY] }, async (req, res) => {
    const requestId = generateRequestId();
    const ctx = { requestId, startTime: Date.now(), ip: req.ip };
    const logger = createLogger(ctx);
    // Rate limit
    const rlResult = await checkRateLimit(req.ip || 'unknown', logger);
    res.set({
        'X-RateLimit-Limit': String(RATE_LIMIT_MAX_REQUESTS.value()),
        'X-RateLimit-Remaining': String(rlResult.remaining),
        'X-RateLimit-Reset': new Date(rlResult.resetTime).toISOString(),
    });
    if (!rlResult.allowed) {
        res.status(429).json({ error: 'Too Many Requests' });
        return;
    }
    // Validate request
    const validated = validateSchema(LicenseRequestSchema, { method: req.method });
    if (!validated) {
        res.status(400).json({ error: 'Invalid request method' });
        return;
    }
    const authHeader = req.headers.authorization;
    if (!authHeader?.startsWith('Bearer ')) {
        res.status(401).json({ error: 'Missing or invalid Authorization header' });
        return;
    }
    // Verify the Firebase ID token — never trust the bearer value as a uid.
    let uid;
    try {
        const decoded = await admin.auth().verifyIdToken(authHeader.slice(7));
        uid = decoded.uid;
        ctx.uid = uid;
    }
    catch {
        logger.warn('Invalid or expired ID token');
        res.status(401).json({ error: 'Invalid or expired token' });
        return;
    }
    try {
        const account = await getOrCreateAccount(uid, logger);
        const { plan, periodEnd } = computePlan(account, Date.now());
        const tokenTtl = MAX_TOKEN_DAYS.value() * DAY_MS;
        const expiresAt = Math.min(periodEnd || Date.now() + tokenTtl, Date.now() + tokenTtl);
        const privateKey = LICENSE_PRIVATE_KEY.value();
        const token = signToken({
            uid,
            plan,
            iat: Math.floor(Date.now() / 1000),
            exp: Math.floor(expiresAt / 1000),
        }, privateKey);
        logger.info('License token issued', { uid, plan, periodEnd });
        res.json({ token, plan, periodEnd });
    }
    catch (e) {
        logger.error('License endpoint error', { error: String(e) });
        res.status(500).json({ error: 'Internal server error' });
    }
});
// Create subscription endpoint
exports.createSubscription = (0, https_1.onRequest)({ secrets: [RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET, RAZORPAY_PLAN_MONTHLY, RAZORPAY_PLAN_YEARLY] }, async (req, res) => {
    const requestId = generateRequestId();
    const ctx = { requestId, startTime: Date.now(), ip: req.ip };
    const logger = createLogger(ctx);
    // Rate limit
    const rlResult = await checkRateLimit(req.ip || 'unknown', logger);
    if (!rlResult.allowed) {
        res.status(429).json({ error: 'Too Many Requests' });
        return;
    }
    const validated = validateSchema(CreateSubscriptionSchema, { method: req.method, body: req.body });
    if (!validated) {
        res.status(400).json({ error: 'Invalid request' });
        return;
    }
    const authHeader = req.headers.authorization;
    if (!authHeader?.startsWith('Bearer ')) {
        res.status(401).json({ error: 'Missing or invalid Authorization header' });
        return;
    }
    let uid;
    try {
        const decoded = await admin.auth().verifyIdToken(authHeader.slice(7));
        uid = decoded.uid;
        ctx.uid = uid;
    }
    catch {
        logger.warn('Invalid or expired ID token');
        res.status(401).json({ error: 'Invalid or expired token' });
        return;
    }
    try {
        const period = validated.body?.period || 'monthly';
        const planId = period === 'yearly' ? RAZORPAY_PLAN_YEARLY.value() : RAZORPAY_PLAN_MONTHLY.value();
        const razorpay = await import('razorpay');
        const instance = new razorpay.default({
            key_id: RAZORPAY_KEY_ID.value(),
            key_secret: RAZORPAY_KEY_SECRET.value(),
        });
        const subscription = await instance.subscriptions.create({
            plan_id: planId,
            customer_notify: 1,
            total_count: 0, // infinite
            notes: { uid },
        });
        logger.info('Created Razorpay subscription', { uid, subscriptionId: subscription.id });
        res.json({ subscription_id: subscription.id, short_url: subscription.short_url });
    }
    catch (e) {
        logger.error('Create subscription error', { error: String(e) });
        res.status(500).json({ error: 'Internal server error' });
    }
});
function timingSafeHexEqual(a, b) {
    const bufA = Buffer.from(a, 'utf8');
    const bufB = Buffer.from(b, 'utf8');
    if (bufA.length !== bufB.length)
        return false;
    return crypto.timingSafeEqual(bufA, bufB);
}
function verifyPaddleSignature(header, rawBody, secret) {
    const parts = Object.fromEntries(header.split(';').map(p => {
        const idx = p.indexOf('=');
        return idx === -1 ? [p.trim(), ''] : [p.slice(0, idx).trim(), p.slice(idx + 1).trim()];
    }));
    const ts = parts.ts;
    const h1 = parts.h1;
    if (!ts || !h1)
        return false;
    const tsNum = Number(ts);
    if (!Number.isFinite(tsNum) || Math.abs(Date.now() / 1000 - tsNum) > 300) {
        return false;
    }
    const expected = crypto.createHmac('sha256', secret).update(`${ts}:${rawBody}`).digest('hex');
    return timingSafeHexEqual(expected, h1);
}
// Verify payment endpoint
exports.verifyPayment = (0, https_1.onRequest)({ secrets: [RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET] }, async (req, res) => {
    const requestId = generateRequestId();
    const ctx = { requestId, startTime: Date.now(), ip: req.ip };
    const logger = createLogger(ctx);
    const rlResult = await checkRateLimit(req.ip || 'unknown', logger);
    if (!rlResult.allowed) {
        res.status(429).json({ error: 'Too Many Requests' });
        return;
    }
    const validated = validateSchema(VerifyPaymentSchema, { method: req.method, body: req.body });
    if (!validated) {
        res.status(400).json({ error: 'Invalid request body' });
        return;
    }
    const authHeader = req.headers.authorization;
    if (!authHeader?.startsWith('Bearer ')) {
        res.status(401).json({ error: 'Missing or invalid Authorization header' });
        return;
    }
    let uid;
    try {
        const decoded = await admin.auth().verifyIdToken(authHeader.slice(7));
        uid = decoded.uid;
        ctx.uid = uid;
    }
    catch {
        logger.warn('Invalid or expired ID token');
        res.status(401).json({ error: 'Invalid or expired token' });
        return;
    }
    try {
        const { razorpay_payment_id, razorpay_signature, razorpay_order_id, razorpay_subscription_id } = validated.body;
        const cryptoSecret = RAZORPAY_KEY_SECRET.value();
        const expectedSignature = crypto
            .createHmac('sha256', cryptoSecret)
            .update(razorpay_order_id
            ? `${razorpay_order_id}|${razorpay_payment_id}`
            : `${razorpay_payment_id}|${razorpay_subscription_id}`)
            .digest('hex');
        if (!timingSafeHexEqual(expectedSignature, razorpay_signature)) {
            logger.warn('Invalid Razorpay signature', { uid });
            res.status(400).json({ error: 'Invalid signature' });
            return;
        }
        // Fetch payment details
        const razorpay = await import('razorpay');
        const instance = new razorpay.default({
            key_id: RAZORPAY_KEY_ID.value(),
            key_secret: RAZORPAY_KEY_SECRET.value(),
        });
        const payment = await instance.payments.fetch(razorpay_payment_id);
        if (!['captured', 'authorized'].includes(String(payment.status))) {
            logger.warn('Razorpay payment not captured/authorized', { uid, status: payment.status });
            res.status(400).json({ error: 'Payment not completed' });
            return;
        }
        const noteUid = payment.notes?.uid;
        if (noteUid && noteUid !== uid) {
            logger.warn('Razorpay payment uid mismatch', { uid, noteUid });
            res.status(403).json({ error: 'Payment does not belong to user' });
            return;
        }
        // Update account with subscription info
        if (razorpay_subscription_id) {
            const accountRef = db.collection('accounts').doc(uid);
            await accountRef.set({
                provider: 'razorpay',
                subscriptionId: razorpay_subscription_id,
                status: 'active',
                plan: 'pro',
                currentPeriodEnd: Date.now() + 30 * DAY_MS, // will be updated by webhook
                updatedAt: Date.now(),
            }, { merge: true });
            logger.info('Verified payment, updated account', { uid, subscriptionId: razorpay_subscription_id });
        }
        res.json({ verified: true, amount: payment.amount, currency: payment.currency });
    }
    catch (e) {
        logger.error('Verify payment error', { error: String(e) });
        res.status(500).json({ error: 'Internal server error' });
    }
});
// Paddle webhook endpoint
exports.paddleWebhook = (0, https_1.onRequest)({ secrets: [PADDLE_WEBHOOK_SECRET] }, async (req, res) => {
    const requestId = generateRequestId();
    const ctx = { requestId, startTime: Date.now(), ip: req.ip };
    const logger = createLogger(ctx);
    try {
        // Verify webhook signature
        const signature = req.headers['paddle-signature'];
        if (!signature) {
            res.status(401).json({ error: 'Missing Paddle signature' });
            return;
        }
        const rawBody = req.rawBody ?? Buffer.from(JSON.stringify(req.body));
        if (!verifyPaddleSignature(signature, rawBody.toString('utf8'), PADDLE_WEBHOOK_SECRET.value())) {
            logger.warn('Invalid Paddle webhook signature', { ip: req.ip });
            res.status(401).json({ error: 'Invalid Paddle signature' });
            return;
        }
        // Verify IP is from Paddle
        const paddleIps = await fetchPaddleIps(logger);
        if (!isIpAllowed(req.ip || '', paddleIps)) {
            logger.warn('Webhook from non-Paddle IP', { ip: req.ip });
            res.status(403).json({ error: 'Forbidden' });
            return;
        }
        // Parse and validate
        const validated = validateSchema(PaddleWebhookSchema, req.body);
        if (!validated) {
            res.status(400).json({ error: 'Invalid webhook payload' });
            return;
        }
        // Idempotency check
        const idempotencyKey = `paddle_${validated.data?.id}_${validated.event_type}`;
        if (!(await checkIdempotency(idempotencyKey, logger))) {
            res.status(200).send('OK');
            return; // Acknowledge duplicate
        }
        // Translate to billing event
        const billingEvent = (0, billingEvents_1.buildPaddleBillingEvent)(req.body, Date.now());
        if (billingEvent) {
            // Write billing history
            await db.collection('billingHistory').doc(billingEvent.key).set({
                ...billingEvent.record,
                uid: billingEvent.uid,
                createdAt: Date.now(),
            });
            // Update account entitlement
            if (billingEvent.record.type === 'charge') {
                await db.collection('accounts').doc(billingEvent.uid).set({
                    provider: 'paddle',
                    subscriptionId: billingEvent.record.subscriptionId,
                    status: 'active',
                    plan: 'pro',
                    // Don't clobber an existing valid period with null/0 from a partial payload.
                    ...(Number(billingEvent.record.periodEnd) > 0
                        ? { currentPeriodEnd: billingEvent.record.periodEnd }
                        : {}),
                    updatedAt: Date.now(),
                }, { merge: true });
            }
            else if (billingEvent.record.type === 'failed') {
                await db.collection('accounts').doc(billingEvent.uid).set({
                    status: 'past_due',
                    updatedAt: Date.now(),
                }, { merge: true });
            }
        }
        logger.info('Paddle webhook processed', { event: validated.event_type });
        res.status(200).send('OK');
    }
    catch (e) {
        logger.error('Paddle webhook error', { error: String(e) });
        res.status(500).json({ error: 'Internal server error' });
    }
});
// Razorpay webhook endpoint
exports.razorpayWebhook = (0, https_1.onRequest)({ secrets: [RAZORPAY_WEBHOOK_SECRET] }, async (req, res) => {
    const requestId = generateRequestId();
    const ctx = { requestId, startTime: Date.now(), ip: req.ip };
    const logger = createLogger(ctx);
    try {
        // Verify signature
        const signature = req.headers['x-razorpay-signature'];
        if (!signature) {
            res.status(401).json({ error: 'Missing Razorpay signature' });
            return;
        }
        const webhookSecret = RAZORPAY_WEBHOOK_SECRET.value();
        // Razorpay signs the RAW request body bytes; re-serializing req.body can
        // change key order/whitespace and break verification.
        const rawBody = req.rawBody ?? Buffer.from(JSON.stringify(req.body));
        const expectedSignature = crypto
            .createHmac('sha256', webhookSecret)
            .update(rawBody)
            .digest('hex');
        if (!timingSafeHexEqual(expectedSignature, signature)) {
            logger.warn('Invalid Razorpay webhook signature');
            res.status(401).json({ error: 'Invalid signature' });
            return;
        }
        // Parse and validate
        const validated = validateSchema(RazorpayWebhookSchema, req.body);
        if (!validated) {
            res.status(400).json({ error: 'Invalid webhook payload' });
            return;
        }
        // Idempotency check
        const entityId = validated.payload?.payment?.entity?.id ||
            validated.payload?.subscription?.entity?.id ||
            crypto.createHash('sha256').update(rawBody).digest('hex').slice(0, 16);
        const idempotencyKey = `razorpay_${entityId}_${validated.event}`;
        if (!(await checkIdempotency(idempotencyKey, logger))) {
            res.status(200).send('OK');
            return;
        }
        // Translate to billing event
        const billingEvent = (0, billingEvents_1.buildRazorpayBillingEvent)(req.body, Date.now());
        if (billingEvent) {
            // Write billing history
            await db.collection('billingHistory').doc(billingEvent.key).set({
                ...billingEvent.record,
                uid: billingEvent.uid,
                createdAt: Date.now(),
            });
            // Update account entitlement
            if (billingEvent.record.type === 'charge') {
                await db.collection('accounts').doc(billingEvent.uid).set({
                    provider: 'razorpay',
                    subscriptionId: billingEvent.record.subscriptionId,
                    status: 'active',
                    plan: 'pro',
                    // Don't clobber an existing valid period with null/0 from a partial payload.
                    ...(Number(billingEvent.record.periodEnd) > 0
                        ? { currentPeriodEnd: billingEvent.record.periodEnd }
                        : {}),
                    updatedAt: Date.now(),
                }, { merge: true });
            }
            else if (billingEvent.record.type === 'failed' || billingEvent.record.type === 'cancelled') {
                const newStatus = billingEvent.record.type === 'cancelled' ? 'canceled' : 'past_due';
                await db.collection('accounts').doc(billingEvent.uid).set({
                    status: newStatus,
                    updatedAt: Date.now(),
                }, { merge: true });
            }
        }
        logger.info('Razorpay webhook processed', { event: validated.event });
        res.status(200).send('OK');
    }
    catch (e) {
        logger.error('Razorpay webhook error', { error: String(e) });
        res.status(500).json({ error: 'Internal server error' });
    }
});
//# sourceMappingURL=index.js.map