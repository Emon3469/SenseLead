/**
 * Enrichment service — orchestration layer.
 *
 * Responsibilities:
 *  - Cache lookup before calling a provider (avoids burning API credits)
 *  - Delegation to the configured provider (Strategy pattern)
 *  - Graceful degradation: a failed enrichment never blocks the workflow; the
 *    lead is flagged as "unenriched" and the AI analysis still runs on raw data
 *  - Recording of enrichment outcomes for auditability
 */
import type { ClientSession } from 'mongoose';
import { config } from '../../config/index.js';
import { childLogger } from '../../config/logger.js';
import { EnrichmentCache } from '../../models/enrichment-cache.model.js';
import type { EnrichmentData } from '../../models/lead.model.js';
import { getCacheStore } from '../../infra/cache.js';
import { emailDomain, normalizeEmail, sha256 } from '../../utils/helpers.js';
import { CircuitOpenError, ExternalServiceError } from '../../utils/errors.js';
import type {
  EnrichmentProvider,
  EnrichmentRequest,
} from './enrichment-provider.js';
import { HunterProvider } from './providers/hunter.provider.js';
import { MockEnrichmentProvider } from './providers/mock.provider.js';

const log = childLogger('enrichment');

export interface EnrichmentOutcome {
  data: EnrichmentData;
  /** Where the data came from. */
  source: 'cache' | 'provider';
  /** True when enrichment failed and we fell back to raw lead data. */
  degraded: boolean;
  error?: string;
  durationMs: number;
}

export class EnrichmentService {
  private readonly provider: EnrichmentProvider;

  constructor(provider?: EnrichmentProvider) {
    this.provider = provider ?? this.createDefaultProvider();
  }

  private createDefaultProvider(): EnrichmentProvider {
    if (config.enrichment.provider === 'hunter') {
      return new HunterProvider();
    }
    return new MockEnrichmentProvider();
  }

  get providerName(): string {
    return this.provider.name;
  }

  /**
   * Enriches a lead, using the cache when possible.
   * Never throws: failures are converted into a degraded outcome.
   */
  async enrichLead(
    input: EnrichmentRequest,
    options: { session?: ClientSession; useCache?: boolean } = {},
  ): Promise<EnrichmentOutcome> {
    const startedAt = Date.now();
    const useCache = options.useCache ?? true;
    const normalizedEmail = normalizeEmail(input.email);
    const cacheKey = `enrich:${sha256(normalizedEmail)}`;

    if (useCache) {
      const cached = await this.readCache(cacheKey);
      if (cached) {
        log.debug({ cacheKey }, 'Enrichment cache hit');
        return {
          data: { ...cached, source: cached.source || this.provider.name },
          source: 'cache',
          degraded: false,
          durationMs: Date.now() - startedAt,
        };
      }
    }

    try {
      const data = await this.provider.enrich({ ...input, email: normalizedEmail });
      if (useCache) {
        await this.writeCache(cacheKey, data, 'email');
      }
      return { data, source: 'provider', degraded: false, durationMs: Date.now() - startedAt };
    } catch (error) {
      const message = (error as Error)?.message ?? 'Enrichment failed';
      const isExpected = error instanceof ExternalServiceError || error instanceof CircuitOpenError;
      if (!isExpected && (error as Error)?.name === 'EnrichmentNotFoundError') {
        log.info({ err: message }, 'No enrichment data available');
      } else {
        log.warn({ err: message }, 'Enrichment failed; degrading gracefully');
      }

      // Negative-cache "not found" results briefly to avoid hammering the API.
      if (useCache && (error as Error)?.name === 'EnrichmentNotFoundError') {
        await this.writeCache(
          cacheKey,
          {
            source: this.provider.name,
            status: 'failed',
            fetchedAt: new Date(),
            error: message,
          },
          'email',
          300,
        );
      }

      return {
        data: {
          source: this.provider.name,
          status: 'failed',
          fetchedAt: new Date(),
          error: message,
        },
        source: 'provider',
        degraded: true,
        error: message,
        durationMs: Date.now() - startedAt,
      };
    }
  }

  private async readCache(cacheKey: string): Promise<EnrichmentData | null> {
    try {
      const cache = await getCacheStore();
      const raw = await cache.get(cacheKey);
      if (raw) {
        const parsed = JSON.parse(raw) as EnrichmentData;
        if (parsed.status === 'success') return parsed;
        return null;
      }
    } catch (error) {
      log.warn({ err: (error as Error)?.message }, 'Cache read failed; bypassing cache');
    }

    // Fall back to the persistent cache collection (works without Redis).
    try {
      const doc = await EnrichmentCache.findOne({ key: cacheKey, expiresAt: { $gt: new Date() } }).lean();
      if (doc?.data && doc.data.status === 'success') return doc.data as EnrichmentData;
    } catch (error) {
      log.warn({ err: (error as Error)?.message }, 'Persistent cache read failed');
    }
    return null;
  }

  private async writeCache(
    cacheKey: string,
    data: EnrichmentData,
    kind: 'email' | 'domain',
    ttlSeconds: number = config.enrichment.cacheTtlSeconds,
  ): Promise<void> {
    try {
      const cache = await getCacheStore();
      await cache.set(cacheKey, JSON.stringify(data), ttlSeconds);
    } catch (error) {
      log.warn({ err: (error as Error)?.message }, 'Cache write failed');
    }

    try {
      await EnrichmentCache.findOneAndUpdate(
        { key: cacheKey },
        {
          key: cacheKey,
          kind,
          data,
          status: data.status === 'success' ? 'hit' : 'miss',
          hits: 1,
          expiresAt: new Date(Date.now() + ttlSeconds * 1000),
        },
        { upsert: true },
      ).exec();
    } catch (error) {
      log.warn({ err: (error as Error)?.message }, 'Persistent cache write failed');
    }
  }

  /** Cache key helper exposed for tests and the admin API. */
  static cacheKeyFor(email: string): string {
    return `enrich:${sha256(normalizeEmail(email))}`;
  }

  /** Domain-level cache key, used when only firmographics are needed. */
  static domainCacheKeyFor(domain: string): string {
    return `enrich:domain:${sha256(domain.toLowerCase())}`;
  }

  static domainFromEmail(email: string): string {
    return emailDomain(email);
  }
}
