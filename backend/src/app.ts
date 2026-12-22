/**
 * Composition root.
 *
 * All concrete dependencies are wired here and nowhere else. Services depend on
 * interfaces, which is what makes the whole stack testable without touching a
 * network, a database or an API key.
 */
import express, { type Express, type Request, type Response } from 'express';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import helmet from 'helmet';
import compression from 'compression';
import hpp from 'hpp';
import { pinoHttp } from 'pino-http';
import { config } from './config/index.js';
import { logger } from './config/logger.js';
import { buildRouter, type RouterDeps } from './routes/index.js';
import { AuthService } from './services/auth/auth.service.js';
import { LeadService } from './services/lead/lead.service.js';
import { AiService } from './services/ai/ai.service.js';
import { EnrichmentService } from './services/enrichment/enrichment.service.js';
import { MockLlmProvider } from './services/ai/llm/mock-llm.provider.js';
import { OpenAiProvider } from './services/ai/llm/openai.provider.js';
import { AnthropicProvider } from './services/ai/llm/anthropic.provider.js';
import { GeminiProvider } from './services/ai/llm/gemini.provider.js';
import { MongoKnowledgeRetriever } from './services/ai/rag/retriever.js';
import type { LlmProvider } from './services/ai/llm/llm-provider.js';
import type { VectorStore } from './services/ai/rag/retriever.js';
import { errorHandler, notFoundHandler } from './middleware/error-handler.js';
import { AppError } from './utils/errors.js';
import { getRateLimiters } from './middleware/rate-limit.js';
import {
  contentSecurityPolicy,
  correlationId,
  hidePoweredBy,
  noStore,
  sanitizeRequestBody,
} from './middleware/request-context.js';
import {
  httpRequestDuration,
  httpRequestsTotal,
  metricsHandler,
} from './infra/metrics.js';

export interface AppOverrides {
  llmProvider?: LlmProvider;
  retriever?: VectorStore;
  enrichmentService?: EnrichmentService;
  leadService?: LeadService;
  authService?: AuthService;
  aiService?: AiService;
}

/** Chooses the LLM implementation that matches the configured provider. */
export function createLlmProvider(): LlmProvider {
  switch (config.ai.provider) {
    case 'openai':
      return new OpenAiProvider({
        apiKey: config.ai.openai.apiKey,
        model: config.ai.openai.model,
        baseUrl: config.ai.openai.baseUrl,
      });
    case 'anthropic':
      return new AnthropicProvider({
        apiKey: config.ai.anthropic.apiKey,
        model: config.ai.anthropic.model,
        baseUrl: config.ai.anthropic.baseUrl,
      });
    case 'gemini':
      return new GeminiProvider({
        apiKey: config.ai.gemini.apiKey,
        model: config.ai.gemini.model,
        baseUrl: config.ai.gemini.baseUrl,
      });
    case 'mock':
    default:
      return new MockLlmProvider();
  }
}

/** Builds the Express application with all middleware and routes attached. */
export async function createApp(overrides: AppOverrides = {}): Promise<Express> {
  const app = express();

  app.set('trust proxy', 1);
  app.disable('x-powered-by');

  const enrichmentService = overrides.enrichmentService ?? new EnrichmentService();
  const leadService = overrides.leadService ?? new LeadService();
  const authService = overrides.authService ?? new AuthService();
  const llmProvider = overrides.llmProvider ?? createLlmProvider();
  const retriever = overrides.retriever ?? new MongoKnowledgeRetriever();
  const aiService =
    overrides.aiService ?? new AiService({ llm: llmProvider, retriever, enrichment: enrichmentService });

  // ── Security ──────────────────────────────────────────────────────────
  app.use(
    helmet({
      contentSecurityPolicy: false,
      crossOriginResourcePolicy: { policy: 'cross-origin' },
    }),
  );
  app.use(cors({
    origin: (origin, callback) => {
      // Allow same-origin/server-to-server calls (no Origin header).
      if (!origin) {
        callback(null, true);
        return;
      }
      const normalizedOrigin = origin.replace(/\/+$/, '');
      if (config.cors.origins.includes(normalizedOrigin) || config.cors.origins.includes('*')) {
        callback(null, true);
        return;
      }
      callback(
        new AppError(`Origin ${origin} is not allowed by CORS`, {
          code: 'FORBIDDEN',
          statusCode: 403,
        }),
      );
    },
    credentials: true,
    exposedHeaders: ['X-Request-Id', 'RateLimit', 'RateLimit-Policy'],
  }));
  app.use(hpp());
  app.use(compression());
  app.use(express.json({ limit: '256kb' }));
  app.use(express.urlencoded({ extended: false, limit: '256kb' }));
  app.use(cookieParser());
  app.use(hidePoweredBy);
  app.use(contentSecurityPolicy);
  app.use(correlationId);
  app.use(sanitizeRequestBody);
  app.use(noStore);

  // ── Logging + metrics ─────────────────────────────────────────────────
  app.use(
    pinoHttp<Request, Response>({
      logger,
      genReqId: (req) => (req as Request & { id?: string }).id,
      customLogLevel: (_req, res, err) => {
        if (err || res.statusCode >= 500) return 'error';
        if (res.statusCode >= 400) return 'warn';
        return 'info';
      },
      customSuccessMessage: (req, res) => `${req.method} ${req.originalUrl} -> ${res.statusCode}`,
      autoLogging: { ignore: (req) => req.url === '/health' || req.url === '/metrics' },
    }),
  );

  app.use((req, res, next) => {
    const startedAt = process.hrtime.bigint();
    res.on('finish', () => {
      const durationSeconds = Number(process.hrtime.bigint() - startedAt) / 1_000_000_000;
      const route = req.route?.path ? `${req.baseUrl ?? ''}${req.route.path}` : (req.path ?? 'unknown');
      const labels = {
        method: req.method,
        route,
        status_code: String(res.statusCode),
      };
      httpRequestDuration.observe(labels, durationSeconds);
      httpRequestsTotal.inc(labels);
    });
    next();
  });

  // ── Rate limiting ─────────────────────────────────────────────────────
  const limiters = await getRateLimiters();
  app.use('/api', limiters.global);
  app.use('/api/auth/login', limiters.auth);
  app.use('/api/auth/register', limiters.auth);
  app.use('/api/leads', limiters.enrichment);
  app.use('/api/ai', limiters.ai);

  // ── Routes ────────────────────────────────────────────────────────────
  app.get('/', (_req: Request, res: Response) => {
    res.status(200).json({
      status: 'ok',
      service: 'leadforge-ai',
      api: '/api',
      health: '/api/health',
    });
  });

  const deps: RouterDeps = { authService, leadService, aiService, enrichmentService };
  app.use('/api', buildRouter(deps));

  app.get('/metrics', metricsHandler);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
