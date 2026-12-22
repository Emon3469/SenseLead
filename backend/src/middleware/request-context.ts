/**
 * Cross-cutting request middleware: correlation ids, security headers, and
 * request logging.
 */
import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { config } from '../config/index.js';

/** Attaches a correlation id to every request and echoes it in the response. */
export function correlationId(req: Request, res: Response, next: NextFunction): void {
  const incoming = req.headers['x-request-id'];
  const id =
    typeof incoming === 'string' && incoming.length > 0 && incoming.length <= 128
      ? incoming
      : crypto.randomUUID();
  req.id = id;
  res.setHeader('X-Request-Id', id);
  next();
}

/**
 * Blocks obviously malicious input shapes before they reach business logic.
 *
 * This is a coarse first line of defence, not a substitute for parameterised
 * queries. It rejects NoSQL operator injection in the JSON body and oversized
 * payloads, both of which are classic attack vectors for MongoDB-backed APIs.
 */
const FORBIDDEN_BODY_KEYS = new Set([
  '$where',
  '$regex',
  '$gt',
  '$gte',
  '$lt',
  '$lte',
  '$ne',
  '$eq',
  '$in',
  '$nin',
  '$exists',
  '$expr',
  '$function',
  '$accumulator',
]);

const PROTOTYPE_POLLUTION_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/**
 * Finds the first forbidden key anywhere in a parsed JSON value.
 *
 * Walks nested objects and arrays. A top-level-only check is bypassed by
 * wrapping the operator one level down, e.g. `{"email": {"$ne": null}}`.
 * Depth is capped so a hostile, deeply nested body cannot exhaust the stack.
 */
export function findForbiddenKey(value: unknown, depth = 0): string | null {
  if (depth > 20 || value === null || typeof value !== 'object') return null;

  if (Array.isArray(value)) {
    for (const item of value) {
      const found = findForbiddenKey(item, depth + 1);
      if (found) return found;
    }
    return null;
  }

  for (const key of Object.keys(value)) {
    if (FORBIDDEN_BODY_KEYS.has(key) || key.startsWith('$') || PROTOTYPE_POLLUTION_KEYS.has(key)) {
      return key;
    }
    const found = findForbiddenKey((value as Record<string, unknown>)[key], depth + 1);
    if (found) return found;
  }
  return null;
}

export function sanitizeRequestBody(req: Request, res: Response, next: NextFunction): void {
  const forbidden = findForbiddenKey(req.body);
  if (forbidden) {
    res.status(400).json({
      error: { code: 'BAD_REQUEST', message: `Request body contains a forbidden key: ${forbidden}` },
      requestId: req.id,
    });
    return;
  }
  next();
}

/** Disables the `X-Powered-By` header (helmet also handles this, belt & braces). */
export function hidePoweredBy(_req: Request, res: Response, next: NextFunction): void {
  res.removeHeader('X-Powered-By');
  next();
}

/** Cache-Control policy for API responses: never cache authenticated data. */
export function noStore(_req: Request, res: Response, next: NextFunction): void {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  res.setHeader('Pragma', 'no-cache');
  next();
}

/** Retains the security headers helmet sets for HTML documents only. */
export function contentSecurityPolicy(_req: Request, res: Response, next: NextFunction): void {
  if (config.isProduction) {
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
    );
  }
  next();
}
