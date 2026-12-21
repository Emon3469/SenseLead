/**
 * Prometheus-style metrics.
 *
 * Exposed on `/metrics` for scraping. Kept dependency-light (prom-client) and
 * entirely optional via `METRICS_ENABLED`.
 */
import client from 'prom-client';
import { config } from '../config/index.js';

const registry = new client.Registry();

registry.setDefaultLabels({ service: 'leadforge-api' });

client.collectDefaultMetrics({ register: registry, prefix: 'leadforge_' });

export const httpRequestDuration = new client.Histogram({
  name: 'leadforge_http_request_duration_seconds',
  help: 'Duration of HTTP requests in seconds',
  labelNames: ['method', 'route', 'status_code'] as const,
  buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
  registers: [registry],
});

export const httpRequestsTotal = new client.Counter({
  name: 'leadforge_http_requests_total',
  help: 'Total number of HTTP requests',
  labelNames: ['method', 'route', 'status_code'] as const,
  registers: [registry],
});

export const aiAnalysisDuration = new client.Histogram({
  name: 'leadforge_ai_analysis_duration_seconds',
  help: 'Duration of AI analysis runs',
  labelNames: ['provider', 'outcome'] as const,
  buckets: [0.1, 0.25, 0.5, 1, 2.5, 5, 10, 20, 45],
  registers: [registry],
});

export const aiAnalysisTotal = new client.Counter({
  name: 'leadforge_ai_analyses_total',
  help: 'Total AI analyses by outcome',
  labelNames: ['provider', 'outcome'] as const,
  registers: [registry],
});

export const enrichmentTotal = new client.Counter({
  name: 'leadforge_enrichment_total',
  help: 'Total enrichment attempts by source and result',
  labelNames: ['source', 'result'] as const,
  registers: [registry],
});

export const aiTokensTotal = new client.Counter({
  name: 'leadforge_ai_tokens_total',
  help: 'Total AI tokens consumed',
  labelNames: ['provider', 'kind'] as const,
  registers: [registry],
});

export async function metricsHandler(_req: unknown, res: {
  set: (k: string, v: string) => void;
  send: (body: string) => void;
}): Promise<void> {
  if (!config.metricsEnabled) {
    res.set('Content-Type', 'text/plain');
    res.send('# metrics disabled');
    return;
  }
  res.set('Content-Type', registry.contentType);
  res.send(await registry.metrics());
}
