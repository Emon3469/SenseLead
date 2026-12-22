/**
 * Global test setup.
 *
 * Sets the environment to a deterministic, offline-friendly configuration
 * before any application module is imported. Because `src/config/index.ts`
 * validates the environment at import time, this must run first.
 */
process.env.NODE_ENV = 'test';
process.env.MONGODB_URI = process.env.MONGODB_URI ?? 'mongodb://127.0.0.1:27017/leadforge-test';
process.env.JWT_ACCESS_SECRET =
  process.env.JWT_ACCESS_SECRET ?? 'test-access-secret-that-is-at-least-32-characters-long';
process.env.JWT_REFRESH_SECRET =
  process.env.JWT_REFRESH_SECRET ?? 'test-refresh-secret-that-is-at-least-32-characters-long';
process.env.ENRICHMENT_PROVIDER = 'mock';
process.env.AI_PROVIDER = 'mock';
process.env.BCRYPT_ROUNDS = '4';
process.env.LOG_LEVEL = 'silent';
// High enough that the suite is not throttled, within the config's max of 1000.
process.env.RATE_LIMIT_MAX = '1000';
process.env.AUTH_RATE_LIMIT_MAX = '1000';
process.env.AI_RATE_LIMIT_MAX = '1000';
process.env.ENRICHMENT_RATE_LIMIT_MAX = '1000';
// Remove any inherited Redis configuration so tests never touch a real server.
// `src/config/index.ts` also ignores REDIS_URL in test mode; this covers the
// window before that module is imported.
delete process.env.REDIS_URL;
