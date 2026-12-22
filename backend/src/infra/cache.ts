/**
 * Redis-backed cache with an in-memory fallback.
 *
 * The API must run without Redis (a common constraint on free tiers and in CI),
 * so the cache interface has two implementations that behave identically. The
 * in-memory implementation uses a lazy TTL map plus a periodic sweep, which
 * keeps a single-process deployment correct without any extra infrastructure.
 */
import { Redis } from 'ioredis';
import { config } from '../config/index.js';
import { childLogger } from '../config/logger.js';

const log = childLogger('cache');

export interface CacheStore {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, ttlSeconds?: number): Promise<void>;
  del(key: string): Promise<void>;
  /** Returns true when a Redis-backed store is in use. */
  readonly distributed: boolean;
  close(): Promise<void>;
}

/** In-memory cache used when REDIS_URL is unset or Redis is unreachable. */
export class MemoryCacheStore implements CacheStore {
  readonly distributed = false;
  private readonly store = new Map<string, { value: string; expiresAt: number }>();
  private readonly sweeper: NodeJS.Timeout;

  constructor(private readonly defaultTtlSeconds = 300) {
    this.sweeper = setInterval(() => this.sweep(), 60_000);
    // Do not keep the process alive purely for the sweeper.
    this.sweeper.unref?.();
  }

  async get(key: string): Promise<string | null> {
    const entry = this.store.get(key);
    if (!entry) return null;
    if (entry.expiresAt <= Date.now()) {
      this.store.delete(key);
      return null;
    }
    return entry.value;
  }

  async set(key: string, value: string, ttlSeconds?: number): Promise<void> {
    const ttl = ttlSeconds ?? this.defaultTtlSeconds;
    this.store.set(key, { value, expiresAt: Date.now() + ttl * 1000 });
  }

  async del(key: string): Promise<void> {
    this.store.delete(key);
  }

  private sweep(): void {
    const now = Date.now();
    for (const [key, entry] of this.store.entries()) {
      if (entry.expiresAt <= now) this.store.delete(key);
    }
  }

  async close(): Promise<void> {
    clearInterval(this.sweeper);
    this.store.clear();
  }
}

/** Redis-backed cache (shared across API instances). */
export class RedisCacheStore implements CacheStore {
  readonly distributed = true;
  private redis: Redis;
  /** Flips to false the first time a command fails, so callers can degrade. */
  private healthy = true;

  constructor(url: string) {
    this.redis = new Redis(url, {
      lazyConnect: true,
      maxRetriesPerRequest: 2,
      enableOfflineQueue: false,
      connectTimeout: 5000,
    });
    this.redis.on('error', (error) => log.warn({ err: error }, 'Redis error'));
  }

  async get(key: string): Promise<string | null> {
    try {
      return await this.redis.get(key);
    } catch (error) {
      log.warn({ err: error }, 'Redis GET failed; treating as miss');
      this.healthy = false;
      return null;
    }
  }

  async set(key: string, value: string, ttlSeconds = 300): Promise<void> {
    try {
      await this.redis.set(key, value, 'EX', Math.max(1, Math.floor(ttlSeconds)));
    } catch (error) {
      log.warn({ err: error }, 'Redis SET failed; continuing without cache');
      this.healthy = false;
    }
  }

  async del(key: string): Promise<void> {
    try {
      await this.redis.del(key);
    } catch (error) {
      log.warn({ err: error }, 'Redis DEL failed');
      this.healthy = false;
    }
  }

  /**
   * Pings the server.
   *
   * `get` swallows connection failures and returns `null`, so it cannot be
   * used to decide whether Redis is actually usable — a dedicated `PING` is
   * required for the startup health check.
   */
  async ping(): Promise<boolean> {
    try {
      // With `lazyConnect: true` and `enableOfflineQueue: false`, calling
      // `ping()` before `connect()` fails immediately because the socket is
      // not open yet. Connect explicitly when not already connected/ready.
      if (this.redis.status === 'wait' || this.redis.status === 'close' || this.redis.status === 'end') {
        await this.redis.connect();
      }
      const reply = await this.redis.ping();
      this.healthy = reply === 'PONG';
      return this.healthy;
    } catch (error) {
      log.warn({ err: error }, 'Redis PING failed');
      this.healthy = false;
      return false;
    }
  }

  get isHealthy(): boolean {
    return this.healthy;
  }

  async close(): Promise<void> {
    try {
      await this.redis.quit();
    } catch {
      this.redis.disconnect();
    }
  }
}

let store: CacheStore | null = null;

/**
 * Returns the process-wide cache store, initialising Redis when configured.
 * Falls back to the in-memory store if Redis cannot be reached.
 */
export async function getCacheStore(): Promise<CacheStore> {
  if (store) return store;

  if (config.redis.url) {
    const redisStore = new RedisCacheStore(config.redis.url);
    const reachable = await redisStore.ping();
    if (reachable) {
      store = redisStore;
      log.info('Using Redis cache store');
      return store;
    } else {
      log.warn('Redis unavailable; falling back to in-memory cache');
      await redisStore.close();
    }
  }

  store = new MemoryCacheStore();
  log.info('Using in-memory cache store');
  return store;
}

/** Allows tests to inject a cache implementation. */
export function setCacheStore(next: CacheStore | null): void {
  store = next;
}

export async function closeCacheStore(): Promise<void> {
  if (!store) return;
  await store.close();
  store = null;
}
