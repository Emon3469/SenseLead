/**
 * Typed, validated application configuration.
 *
 * Everything the process needs from the environment is parsed here, once, at
 * boot. If a required variable is missing or malformed the process fails fast
 * rather than surfacing a confusing runtime error later.
 */
import { config as loadDotenv } from 'dotenv';
import path from 'node:path';
import { z } from 'zod';

// `dotenv` must never override a variable that is already set in the real
// environment. Without `override: false` the file's values silently win over
// anything the shell, CI or test harness provided - which is how a local
// `.env` could force the test suite to talk to a live Redis instance.
loadDotenv({ override: false });

const NODE_ENV = process.env.NODE_ENV ?? 'development';
const isProduction = NODE_ENV === 'production';
const isTest = NODE_ENV === 'test';

/** Accepts "true"/"1"/"yes" as truthy, anything else is false. */
const booleanFromEnv = (defaultValue: boolean) =>
  z
    .string()
    .optional()
    .transform((raw) => {
      if (raw === undefined || raw.trim() === '') return defaultValue;
      return ['true', '1', 'yes', 'on'].includes(raw.trim().toLowerCase());
    });

const intFromEnv = (defaultValue: number, min: number, max: number) =>
  z
    .string()
    .optional()
    .transform((raw) => (raw === undefined || raw.trim() === '' ? defaultValue : Number(raw)))
    .pipe(z.number().int().min(min).max(max));

const csvFromEnv = z
  .string()
  .optional()
  .transform((raw) =>
    (raw ?? '')
      .split(',')
      .map((item) => item.trim().replace(/\/+$/, ''))
      .filter(Boolean),
  );

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: intFromEnv(4000, 1, 65535),
    HOST: z.string().default('0.0.0.0'),
    API_BASE_URL: z.string().url().default('http://localhost:4000'),

    MONGODB_URI: z.string().min(1, 'MONGODB_URI is required'),

    JWT_ACCESS_SECRET: z.string().min(32, 'JWT_ACCESS_SECRET must be at least 32 characters'),
    JWT_REFRESH_SECRET: z.string().min(32, 'JWT_REFRESH_SECRET must be at least 32 characters'),
    JWT_ACCESS_TTL: z.string().default('15m'),
    JWT_REFRESH_TTL: z.string().default('7d'),
    BCRYPT_ROUNDS: intFromEnv(12, 4, 15),

    CORS_ORIGINS: csvFromEnv,

    REDIS_URL: z
      .string()
      .optional()
      .transform((raw) => (raw && raw.trim() !== '' ? raw.trim() : undefined)),

    ENRICHMENT_PROVIDER: z.enum(['mock', 'hunter']).default('mock'),
    HUNTER_API_KEY: z.string().optional(),
    HUNTER_BASE_URL: z.string().url().default('https://api.hunter.io/v2'),

    AI_PROVIDER: z.enum(['mock', 'openai', 'anthropic', 'gemini']).default('mock'),
    OPENAI_API_KEY: z.string().optional(),
    OPENAI_MODEL: z.string().default('gpt-4o-mini'),
    OPENAI_BASE_URL: z.string().url().default('https://api.openai.com/v1'),
    ANTHROPIC_API_KEY: z.string().optional(),
    ANTHROPIC_MODEL: z.string().default('claude-sonnet-4-5'),
    ANTHROPIC_BASE_URL: z.string().url().default('https://api.anthropic.com'),
    GEMINI_API_KEY: z.string().optional(),
    GEMINI_MODEL: z.string().default('gemini-2.0-flash'),
    GEMINI_BASE_URL: z.string().url().default('https://generativelanguage.googleapis.com/v1beta'),

    AI_CONFIDENCE_FLOOR: z.coerce.number().min(0).max(1).default(0.55),
    AI_HOT_APPROVAL_THRESHOLD: z.coerce.number().min(0).max(1).default(0.8),
    AI_SCORE_SWING_THRESHOLD: z.coerce.number().min(0).max(1).default(0.35),
    AI_MAX_OUTPUT_TOKENS: intFromEnv(1200, 64, 8192),
    RAG_TOP_K: intFromEnv(5, 1, 20),
    PROMPT_VERSION: z.string().default('2024-06-01.v1'),
    PII_REDACTION_ENABLED: booleanFromEnv(true),

    RATE_LIMIT_WINDOW_MS: intFromEnv(60_000, 1_000, 3_600_000),
    RATE_LIMIT_MAX: intFromEnv(120, 1, 100_000),
    AUTH_RATE_LIMIT_MAX: intFromEnv(10, 1, 1000),
    AI_RATE_LIMIT_MAX: intFromEnv(10, 1, 1000),
    ENRICHMENT_RATE_LIMIT_MAX: intFromEnv(30, 1, 1000),

    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
    METRICS_ENABLED: booleanFromEnv(true),

    // Demo credentials created by `npm run seed`.
    SEED_ADMIN_EMAIL: z.string().email().default('admin@leadforge.dev'),
    SEED_ADMIN_PASSWORD: z.string().min(8).default('AdminPass123'),
    SEED_AGENT_EMAIL: z.string().email().default('agent@leadforge.dev'),
    SEED_AGENT_PASSWORD: z.string().min(8).default('AgentPass123'),
  })
  .superRefine((env, ctx) => {
    if (env.JWT_ACCESS_SECRET === env.JWT_REFRESH_SECRET) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['JWT_REFRESH_SECRET'],
        message: 'JWT_REFRESH_SECRET must differ from JWT_ACCESS_SECRET',
      });
    }

    if (env.ENRICHMENT_PROVIDER === 'hunter' && !env.HUNTER_API_KEY) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['HUNTER_API_KEY'],
        message: 'HUNTER_API_KEY is required when ENRICHMENT_PROVIDER=hunter',
      });
    }

    const providerKeyMap = {
      openai: 'OPENAI_API_KEY',
      anthropic: 'ANTHROPIC_API_KEY',
      gemini: 'GEMINI_API_KEY',
    } as const;

    if (env.AI_PROVIDER !== 'mock') {
      const keyName = providerKeyMap[env.AI_PROVIDER];
      if (!env[keyName]) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [keyName],
          message: `${keyName} is required when AI_PROVIDER=${env.AI_PROVIDER}`,
        });
      }
    }

    if (isProduction && env.JWT_ACCESS_SECRET.startsWith('change-me')) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['JWT_ACCESS_SECRET'],
        message: 'Refusing to boot in production with a placeholder JWT secret',
      });
    }
  });

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  const details = parsed.error.issues.map((issue) => `  - ${issue.path.join('.')}: ${issue.message}`);
  // eslint-disable-next-line no-console
  console.error(`Invalid environment configuration:\n${details.join('\n')}`);
  throw new Error('Invalid environment configuration');
}

const env = parsed.data;

export type AppConfig = typeof env;

/**
 * Cached directory of the built knowledge base (ICP documents) shipped with the app.
 * Resolved once at boot so the RAG retriever never touches the filesystem per query.
 */
export const knowledgeBaseDir = path.resolve(process.cwd(), 'src', 'knowledge');

export const config = {
  env: env.NODE_ENV,
  isProduction,
  isTest,
  isDevelopment: !isProduction && !isTest,
  port: env.PORT,
  host: env.HOST,
  apiBaseUrl: env.API_BASE_URL,
  logLevel: env.LOG_LEVEL,
  metricsEnabled: env.METRICS_ENABLED,

  mongo: {
    uri: env.MONGODB_URI,
  },

  auth: {
    accessSecret: env.JWT_ACCESS_SECRET,
    refreshSecret: env.JWT_REFRESH_SECRET,
    accessTtl: env.JWT_ACCESS_TTL,
    refreshTtl: env.JWT_REFRESH_TTL,
    bcryptRounds: env.BCRYPT_ROUNDS,
    issuer: 'leadforge-ai',
    audience: 'leadforge-ai-clients',
  },

  cors: {
    origins: env.CORS_ORIGINS.length > 0 ? env.CORS_ORIGINS : ['http://localhost:5173'],
  },

  redis: {
    // The test suite must be hermetic: it may not reach out to a real Redis
    // instance, however the URL got into the environment. Beyond the
    // unpredictability of shared state, every rate-limited request would pay
    // a network round-trip, which is what made the suite crawl.
    url: isTest ? undefined : env.REDIS_URL,
  },

  enrichment: {
    provider: env.ENRICHMENT_PROVIDER,
    hunter: {
      apiKey: env.HUNTER_API_KEY ?? '',
      baseUrl: env.HUNTER_BASE_URL,
      timeoutMs: 8000,
      maxRetries: 3,
    },
    cacheTtlSeconds: 60 * 60 * 24 * 7,
  },

  ai: {
    provider: env.AI_PROVIDER,
    confidenceFloor: env.AI_CONFIDENCE_FLOOR,
    hotApprovalThreshold: env.AI_HOT_APPROVAL_THRESHOLD,
    scoreSwingThreshold: env.AI_SCORE_SWING_THRESHOLD,
    maxOutputTokens: env.AI_MAX_OUTPUT_TOKENS,
    ragTopK: env.RAG_TOP_K,
    promptVersion: env.PROMPT_VERSION,
    piiRedactionEnabled: env.PII_REDACTION_ENABLED,
    timeoutMs: 45_000,
    maxRetries: 2,
    openai: { apiKey: env.OPENAI_API_KEY ?? '', model: env.OPENAI_MODEL, baseUrl: env.OPENAI_BASE_URL },
    anthropic: {
      apiKey: env.ANTHROPIC_API_KEY ?? '',
      model: env.ANTHROPIC_MODEL,
      baseUrl: env.ANTHROPIC_BASE_URL,
    },
    gemini: { apiKey: env.GEMINI_API_KEY ?? '', model: env.GEMINI_MODEL, baseUrl: env.GEMINI_BASE_URL },
  },

  rateLimit: {
    windowMs: env.RATE_LIMIT_WINDOW_MS,
    max: env.RATE_LIMIT_MAX,
    authMax: env.AUTH_RATE_LIMIT_MAX,
    aiMax: env.AI_RATE_LIMIT_MAX,
    enrichmentMax: env.ENRICHMENT_RATE_LIMIT_MAX,
  },

  seed: {
    admin: {
      email: env.SEED_ADMIN_EMAIL,
      password: env.SEED_ADMIN_PASSWORD,
    },
    agent: {
      email: env.SEED_AGENT_EMAIL,
      password: env.SEED_AGENT_PASSWORD,
    },
  },
} as const;

export type AppConfigShape = typeof config;
