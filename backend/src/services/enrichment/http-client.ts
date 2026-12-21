/**
 * Resilient HTTP client for third-party APIs.
 *
 * Combines:
 *  - Per-request timeout via AbortController
 *  - Exponential backoff with jitter on retryable failures
 *  - A circuit breaker so a dead upstream is short-circuited
 *  - Classification of HTTP status codes into retryable vs terminal
 *
 * Every failure mode is surfaced as a typed error so callers can decide
 * whether to degrade gracefully (enrichment) or fail hard (auth).
 */
import { CircuitBreaker } from './circuit-breaker.js';
import { ExternalServiceError, ExternalServiceTimeoutError } from '../../utils/errors.js';
import { backoffDelay } from '../../utils/helpers.js';
import { childLogger } from '../../config/logger.js';

const log = childLogger('http-client');

export interface HttpClientOptions {
  name: string;
  baseUrl: string;
  timeoutMs: number;
  maxRetries: number;
  /** Injectable for deterministic tests. */
  fetchImpl?: typeof fetch;
  circuitBreaker?: CircuitBreaker;
  headers?: Record<string, string>;
}

export interface HttpRequestOptions {
  path: string;
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  query?: Record<string, string | number | boolean | undefined>;
  headers?: Record<string, string>;
  body?: unknown;
  /** Overrides the client-level timeout for this call. */
  timeoutMs?: number;
  /** Overrides retryability for this call. */
  retryable?: boolean;
}

export interface HttpResponse<T> {
  status: number;
  data: T;
  headers: Headers;
  /** Number of attempts made (1 = no retry). */
  attempts: number;
}

export class HttpClient {
  private readonly fetchImpl: typeof fetch;
  readonly breaker: CircuitBreaker;

  constructor(private readonly options: HttpClientOptions) {
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
    this.breaker =
      options.circuitBreaker ??
      new CircuitBreaker({
        name: options.name,
        failureThreshold: 5,
        resetTimeoutMs: 30_000,
        onStateChange: (from, to) => log.warn({ service: options.name, from, to }, 'Circuit breaker state changed'),
      });
  }

  /** True when the given HTTP status warrants another attempt. */
  static isRetryableStatus(status: number): boolean {
    return status === 408 || status === 425 || status === 429 || (status >= 500 && status <= 599);
  }

  async request<T>(options: HttpRequestOptions): Promise<HttpResponse<T>> {
    this.breaker.assertAllowed();

    const method = options.method ?? 'GET';
    const url = this.buildUrl(options.path, options.query);
    const timeoutMs = options.timeoutMs ?? this.options.timeoutMs;
    const maxAttempts = Math.max(1, this.options.maxRetries + 1);

    let lastError: unknown;

    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);

      try {
        const response = await this.fetchImpl(url, {
          method,
          headers: {
            Accept: 'application/json',
            ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
            ...this.options.headers,
            ...options.headers,
          },
          body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
          signal: controller.signal,
        });

        clearTimeout(timer);

        if (response.ok) {
          const data = await this.parseBody<T>(response);
          this.breaker.onSuccess();
          return { status: response.status, data, headers: response.headers, attempts: attempt + 1 };
        }

        const errorBody = await this.safeText(response);
        const retryable =
          options.retryable ?? HttpClient.isRetryableStatus(response.status);

        if (!retryable) {
          this.breaker.onFailure();
          throw new ExternalServiceError(
            `Upstream service "${this.options.name}" returned HTTP ${response.status}`,
            { service: this.options.name, statusCode: response.status, retryable: false, details: errorBody.slice(0, 500) },
          );
        }

        lastError = new ExternalServiceError(
          `Upstream service "${this.options.name}" returned HTTP ${response.status}`,
          { service: this.options.name, statusCode: response.status, retryable: true, details: errorBody.slice(0, 500) },
        );

        if (attempt < maxAttempts - 1) {
          const delay = backoffDelay(attempt);
          log.warn(
            { service: this.options.name, status: response.status, attempt: attempt + 1, delay },
            'Retrying upstream request',
          );
          await new Promise((resolve) => setTimeout(resolve, delay));
          continue;
        }
        break;
      } catch (error) {
        clearTimeout(timer);

        if (error instanceof ExternalServiceError && error.retryable === false) {
          throw error;
        }

        const isAbort = (error as { name?: string })?.name === 'AbortError';
        const normalized = isAbort
          ? new ExternalServiceTimeoutError(this.options.name, timeoutMs)
          : new ExternalServiceError(
              `Upstream service "${this.options.name}" request failed: ${(error as Error)?.message ?? 'unknown error'}`,
              { service: this.options.name, retryable: true },
            );

        lastError = normalized;

        if (attempt < maxAttempts - 1) {
          const delay = backoffDelay(attempt);
          log.warn(
            { service: this.options.name, err: (error as Error)?.message, attempt: attempt + 1, delay },
            'Retrying upstream request after failure',
          );
          await new Promise((resolve) => setTimeout(resolve, delay));
          continue;
        }
      }
    }

    this.breaker.onFailure();
    throw lastError instanceof Error
      ? lastError
      : new ExternalServiceError(`Upstream service "${this.options.name}" failed`, {
          service: this.options.name,
          retryable: true,
        });
  }

  private buildUrl(path: string, query?: HttpRequestOptions['query']): string {
    const base = this.options.baseUrl.replace(/\/+$/, '');
    const suffix = path.startsWith('/') ? path : `/${path}`;
    let url = `${base}${suffix}`;
    if (query) {
      const params = new URLSearchParams();
      for (const [key, value] of Object.entries(query)) {
        if (value === undefined || value === null || value === '') continue;
        params.append(key, String(value));
      }
      const qs = params.toString();
      if (qs) url += `?${qs}`;
    }
    return url;
  }

  private async parseBody<T>(response: Response): Promise<T> {
    const contentType = response.headers.get('content-type') ?? '';
    if (response.status === 204) return undefined as unknown as T;
    if (contentType.includes('application/json')) {
      return (await response.json()) as T;
    }
    const text = await response.text();
    try {
      return JSON.parse(text) as T;
    } catch {
      return text as unknown as T;
    }
  }

  private async safeText(response: Response): Promise<string> {
    try {
      return await response.text();
    } catch {
      return '';
    }
  }
}
