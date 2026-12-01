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
import type { Request, Response, NextFunction } from 'express';
export interface RequestContext {
    requestId: string;
    uid?: string;
    startTime: number;
    ip?: string;
}
export declare function generateRequestId(): string;
export declare function createLogger(ctx: RequestContext): {
    info: (msg: string, meta?: Record<string, unknown>) => void;
    warn: (msg: string, meta?: Record<string, unknown>) => void;
    error: (msg: string, meta?: Record<string, unknown>) => void;
};
interface RateLimitResult {
    allowed: boolean;
    remaining: number;
    resetTime: number;
}
/**
 * Check rate limit for an identifier (IP, user ID, etc.)
 * Uses in-memory cache for fast path, Firestore transaction for distributed safety.
 * Returns RateLimitResult with allowed flag and headers.
 */
export declare function checkRateLimit(identifier: string, logger: ReturnType<typeof createLogger>): Promise<RateLimitResult>;
/**
 * Create Express middleware for rate limiting.
 * Uses IP as default identifier; can be customized by providing a key function.
 */
export declare function rateLimitMiddleware(keyFn?: (req: Request) => string): (req: Request, res: Response, next: NextFunction) => Promise<void>;
/** Convert IPv4 address to unsigned 32-bit integer. Returns null for invalid IPs. */
export declare function ipToInt(ip: string): number | null;
/** Check if an IPv4 address matches any CIDR in the allowlist. Returns false for IPv6. */
export declare function isIpAllowed(ip: string, cidrs: string[]): boolean;
/** URL-safe base64 encoding (no padding). */
export declare const b64u: (buf: Buffer | Uint8Array) => string;
/** Sign a payload with Ed25519 private key (PKCS#8 PEM). Returns `base64url(body).base64url(sig)`. */
export declare function signToken(payload: Record<string, unknown>, privateKeyPem: string): string;
export interface AccountData {
    uid: string;
    createdAt: number;
    trialStartedAt: number;
    plan: 'trial' | 'pro' | 'free';
    status: string;
    provider: string | null;
    subscriptionId: string | null;
    currentPeriodEnd: number;
    customerId?: string | null;
    updatedAt: number;
}
/** Compute current plan and period end from account data. */
export declare function computePlan(acct: AccountData, now: number): {
    plan: 'pro' | 'trial' | 'free';
    periodEnd: number;
};
export declare const license: import("firebase-functions/v2/https").HttpsFunction;
export declare const createSubscription: import("firebase-functions/v2/https").HttpsFunction;
export declare const verifyPayment: import("firebase-functions/v2/https").HttpsFunction;
export declare const paddleWebhook: import("firebase-functions/v2/https").HttpsFunction;
export declare const razorpayWebhook: import("firebase-functions/v2/https").HttpsFunction;
export {};
//# sourceMappingURL=index.d.ts.map