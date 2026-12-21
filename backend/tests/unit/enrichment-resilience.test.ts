import { describe, expect, it, vi } from 'vitest';
import { CircuitBreaker } from '../../src/services/enrichment/circuit-breaker.js';
import { HttpClient } from '../../src/services/enrichment/http-client.js';
import { CircuitOpenError, ExternalServiceError } from '../../src/utils/errors.js';

describe('CircuitBreaker', () => {
  it('starts closed', () => {
    const breaker = new CircuitBreaker({ name: 'test', failureThreshold: 2, resetTimeoutMs: 1000 });
    expect(breaker.currentState).toBe('CLOSED');
    expect(breaker.isOpen).toBe(false);
  });

  it('opens after the failure threshold is reached', () => {
    const breaker = new CircuitBreaker({ name: 'test', failureThreshold: 2, resetTimeoutMs: 1000 });
    breaker.onFailure();
    expect(breaker.currentState).toBe('CLOSED');
    breaker.onFailure();
    expect(breaker.currentState).toBe('OPEN');
    expect(breaker.isOpen).toBe(true);
  });

  it('throws CircuitOpenError when open', () => {
    const breaker = new CircuitBreaker({ name: 'test', failureThreshold: 1, resetTimeoutMs: 1000 });
    breaker.onFailure();
    expect(() => breaker.assertAllowed()).toThrow(CircuitOpenError);
  });

  it('closes again after a success', () => {
    const breaker = new CircuitBreaker({ name: 'test', failureThreshold: 1, resetTimeoutMs: 1000 });
    breaker.onFailure();
    breaker.onSuccess();
    expect(breaker.currentState).toBe('CLOSED');
  });

  it('transitions to HALF_OPEN after the reset timeout', () => {
    let now = 1000;
    const breaker = new CircuitBreaker({
      name: 'test',
      failureThreshold: 1,
      resetTimeoutMs: 500,
      now: () => now,
    });
    breaker.onFailure();
    expect(breaker.currentState).toBe('OPEN');
    now += 600;
    expect(breaker.currentState).toBe('HALF_OPEN');
  });

  it('re-opens when a half-open probe fails', () => {
    let now = 1000;
    const breaker = new CircuitBreaker({
      name: 'test',
      failureThreshold: 1,
      resetTimeoutMs: 500,
      now: () => now,
    });
    breaker.onFailure();
    now += 600;
    expect(breaker.currentState).toBe('HALF_OPEN');
    breaker.onFailure();
    expect(breaker.currentState).toBe('OPEN');
  });

  it('closes when a half-open probe succeeds', () => {
    let now = 1000;
    const breaker = new CircuitBreaker({
      name: 'test',
      failureThreshold: 1,
      resetTimeoutMs: 500,
      now: () => now,
    });
    breaker.onFailure();
    now += 600;
    breaker.onSuccess();
    expect(breaker.currentState).toBe('CLOSED');
  });

  it('counts rejections', () => {
    const breaker = new CircuitBreaker({ name: 'test', failureThreshold: 1, resetTimeoutMs: 1000 });
    breaker.onFailure();
    try {
      breaker.assertAllowed();
    } catch {
      /* expected */
    }
    expect(breaker.snapshot().rejectionCount).toBe(1);
  });

  it('notifies on state change', () => {
    const onStateChange = vi.fn();
    const breaker = new CircuitBreaker({
      name: 'test',
      failureThreshold: 1,
      resetTimeoutMs: 1000,
      onStateChange,
    });
    breaker.onFailure();
    expect(onStateChange).toHaveBeenCalledWith('CLOSED', 'OPEN');
  });

  it('can be reset', () => {
    const breaker = new CircuitBreaker({ name: 'test', failureThreshold: 1, resetTimeoutMs: 1000 });
    breaker.onFailure();
    breaker.reset();
    expect(breaker.currentState).toBe('CLOSED');
    expect(breaker.snapshot().failures).toBe(0);
  });
});

/** Builds a fetch stub that returns the given responses in order. */
function stubFetch(responses: Array<{ status: number; body?: unknown; ok?: boolean }>) {
  let call = 0;
  const impl = vi.fn(async () => {
    const spec = responses[Math.min(call, responses.length - 1)]!;
    call += 1;
    const status = spec.status;
    return {
      ok: spec.ok ?? (status >= 200 && status < 300),
      status,
      headers: new Headers({ 'content-type': 'application/json' }),
      json: async () => spec.body ?? {},
      text: async () => JSON.stringify(spec.body ?? {}),
    } as unknown as Response;
  });
  return impl as unknown as typeof fetch;
}

describe('HttpClient', () => {
  it('classifies retryable statuses correctly', () => {
    expect(HttpClient.isRetryableStatus(429)).toBe(true);
    expect(HttpClient.isRetryableStatus(500)).toBe(true);
    expect(HttpClient.isRetryableStatus(503)).toBe(true);
    expect(HttpClient.isRetryableStatus(408)).toBe(true);
    expect(HttpClient.isRetryableStatus(400)).toBe(false);
    expect(HttpClient.isRetryableStatus(404)).toBe(false);
    expect(HttpClient.isRetryableStatus(422)).toBe(false);
  });

  it('returns parsed JSON on success', async () => {
    const client = new HttpClient({
      name: 'test',
      baseUrl: 'https://api.test',
      timeoutMs: 1000,
      maxRetries: 0,
      fetchImpl: stubFetch([{ status: 200, body: { ok: true } }]),
    });
    const response = await client.request<{ ok: boolean }>({ path: '/thing' });
    expect(response.data.ok).toBe(true);
    expect(response.attempts).toBe(1);
  });

  it('retries on a 500 and succeeds on the second attempt', async () => {
    const client = new HttpClient({
      name: 'test',
      baseUrl: 'https://api.test',
      timeoutMs: 1000,
      maxRetries: 2,
      fetchImpl: stubFetch([{ status: 500 }, { status: 200, body: { ok: true } }]),
    });
    const response = await client.request<{ ok: boolean }>({ path: '/thing' });
    expect(response.data.ok).toBe(true);
    expect(response.attempts).toBe(2);
  });

  it('does not retry a 400', async () => {
    const fetchImpl = stubFetch([{ status: 400, body: { error: 'bad' } }]);
    const client = new HttpClient({
      name: 'test',
      baseUrl: 'https://api.test',
      timeoutMs: 1000,
      maxRetries: 3,
      fetchImpl,
    });
    await expect(client.request({ path: '/thing' })).rejects.toThrow(ExternalServiceError);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('throws after exhausting retries', async () => {
    const fetchImpl = stubFetch([{ status: 503 }]);
    const client = new HttpClient({
      name: 'test',
      baseUrl: 'https://api.test',
      timeoutMs: 1000,
      maxRetries: 1,
      fetchImpl,
    });
    await expect(client.request({ path: '/thing' })).rejects.toThrow();
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('opens the circuit after repeated failures', async () => {
    const client = new HttpClient({
      name: 'test',
      baseUrl: 'https://api.test',
      timeoutMs: 1000,
      maxRetries: 0,
      fetchImpl: stubFetch([{ status: 500 }]),
    });
    for (let i = 0; i < 5; i += 1) {
      await expect(client.request({ path: '/thing' })).rejects.toThrow();
    }
    expect(client.breaker.isOpen).toBe(true);
    await expect(client.request({ path: '/thing' })).rejects.toThrow(CircuitOpenError);
  });

  it('builds query strings and skips empty values', async () => {
    const fetchImpl = vi.fn(
      async (_url: string | URL, _init?: RequestInit) =>
        ({
          ok: true,
          status: 200,
          headers: new Headers({ 'content-type': 'application/json' }),
          json: async () => ({}),
          text: async () => '{}',
        }) as unknown as Response,
    );
    const client = new HttpClient({
      name: 'test',
      baseUrl: 'https://api.test/',
      timeoutMs: 1000,
      maxRetries: 0,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    await client.request({ path: '/search', query: { q: 'acme', limit: 10, empty: undefined } });
    const url = String(fetchImpl.mock.calls[0]![0]);
    expect(url).toContain('https://api.test/search?q=acme&limit=10');
    expect(url).not.toContain('empty');
  });

  it('surfaces a network error as a retryable service error', async () => {
    const client = new HttpClient({
      name: 'test',
      baseUrl: 'https://api.test',
      timeoutMs: 1000,
      maxRetries: 0,
      fetchImpl: (async () => {
        throw new Error('ECONNREFUSED');
      }) as unknown as typeof fetch,
    });
    await expect(client.request({ path: '/thing' })).rejects.toThrow(ExternalServiceError);
  });
});
