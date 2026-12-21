/**
 * Rate limiting.
 *
 * Uses `express-rate-limit` with an in-memory store by default and an optional
 * Redis store when `REDIS_URL` is configured (so limits are shared across API
 * instances). Limits are keyed by user id when authenticated and by IP
 * otherwise, which prevents one noisy user from starving a whole NAT range.
 */
import rateLimit, { type Options, type Store } from 'express-rate-limit';
import { RedisStore } from 'rate-limit-redis';
import type { Redis } from 'ioredis';
import { config } from '../config/index.js';
import { childLogger } from '../config/logger.js';

const log = childLogger('rate-limit');

/**
 * A Redis client shared by every limiter.
 *
 * `ioredis` is imported lazily so deployments without Redis never load the
 * driver at all.
 */
let redisClientPromise: Promise<Redis | null> | null = null;

async function resolveRedisClient(): Promise<Redis | null> {
  if (!config.redis.url) return null;
  if (!redisClientPromise) {
    redisClientPromise = (async () => {
      try {
        const { Redis } = await import('ioredis');
        const client = new Redis(config.redis.url!, {
          lazyConnect: true,
          maxRetriesPerRequest: 2,
          enableOfflineQueue: false,
          connectTimeout: 5000,
        });
        // Without a listener, ioredis escalates connection failures to an
        // unhandled `error` event and terminates the process.
        client.on('error', (error: Error) =>
          log.warn({ err: error }, 'Redis connection error; rate limits degrade to memory'),
        );
        await client.connect().catch(() => undefined);
        if (client.status !== 'ready') {
          client.disconnect();
          return null;
        }
        return client;
      } catch (error) {
        log.warn({ err: error }, 'Redis unavailable; using in-memory rate limiting');
        return null;
      }
    })();
  }
  return redisClientPromise;
}

/**
 * Builds a Redis-backed store for a single limiter.
 *
 * Two constraints from `express-rate-limit` / `rate-limit-redis` are honoured:
 *
 * 1. A `Store` instance must not be shared between limiters — each limiter
 *    needs its own instance with a unique key `prefix`.
 * 2. Every Redis command must resolve even when the server is unreachable,
 *    otherwise a transient Redis outage turns into a 500 for every request.
 */
async function resolveStore(keyPrefix: string): Promise<Store | undefined> {
  const client = await resolveRedisClient();
  if (!client) return undefined;

  return new RedisStore({
    prefix: `${keyPrefix}:`,
    sendCommand: async (...args: string[]) => {
      try {
        const reply = await client.call(...(args as [string, ...string[]]));
        // The store expects a scalar reply; `null` reads as "no hit yet".
        return reply === null ? 0 : (reply as string | number | boolean);
      } catch (error) {
        log.warn({ err: error }, 'Redis rate-limit command failed');
        // Returning 0 keeps the limiter permissive rather than failing the
        // request, so a short Redis outage relaxes the limit instead of
        // breaking the endpoint.
        return 0;
      }
    },
  });
}

async function buildLimiter(options: {
  windowMs: number;
  max: number;
  keyPrefix: string;
  message?: string;
}): Promise<ReturnType<typeof rateLimit>> {
  const store = await resolveStore(options.keyPrefix);
  const limiterOptions: Partial<Options> = {
    windowMs: options.windowMs,
    max: options.max,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req) => {
      const userId = req.user?.id;
      if (userId) return `u:${userId}`;
      return `ip:${req.ip ?? 'unknown'}`;
    },
    message: {
      error: {
        code: 'RATE_LIMITED',
        message: options.message ?? 'Too many requests. Please slow down and try again shortly.',
      },
    },
  };
  if (store) limiterOptions.store = store;
  return rateLimit(limiterOptions);
}

let globalLimiter: ReturnType<typeof rateLimit> | null = null;
let authLimiter: ReturnType<typeof rateLimit> | null = null;
let aiLimiter: ReturnType<typeof rateLimit> | null = null;
let enrichmentLimiter: ReturnType<typeof rateLimit> | null = null;

export async function getRateLimiters() {
  if (!globalLimiter) globalLimiter = await buildLimiter({ windowMs: config.rateLimit.windowMs, max: config.rateLimit.max, keyPrefix: 'rl-global' });
  if (!authLimiter) authLimiter = await buildLimiter({ windowMs: config.rateLimit.windowMs, max: config.rateLimit.authMax, keyPrefix: 'rl-auth', message: 'Too many authentication attempts. Please wait before trying again.' });
  if (!aiLimiter) aiLimiter = await buildLimiter({ windowMs: config.rateLimit.windowMs, max: config.rateLimit.aiMax, keyPrefix: 'rl-ai', message: 'Too many AI analysis requests. Please wait before trying again.' });
  if (!enrichmentLimiter) enrichmentLimiter = await buildLimiter({ windowMs: config.rateLimit.windowMs, max: config.rateLimit.enrichmentMax, keyPrefix: 'rl-enrich' });
  return {
    global: globalLimiter,
    auth: authLimiter,
    ai: aiLimiter,
    enrichment: enrichmentLimiter,
  };
}

/** Test seam: resets the memoised limiters. */
export function resetRateLimiters(): void {
  globalLimiter = null;
  authLimiter = null;
  aiLimiter = null;
  enrichmentLimiter = null;
  redisClientPromise = null;
}
