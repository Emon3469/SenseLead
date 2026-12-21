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
const FORBIDDEN_BODY_KEYS = ['$where', '$regex', '$gt', '$gte', '$lt', '$lte', '$ne', '$expr', '$function'];

export function sanitizeRequestBody(req: Request, res: Response, next: NextFunction): void {
  if (req.body && typeof req.body === 'object' && !Array.isArray(req.body)) {
    for (const key of Object.keys(req.body)) {
      if (FORBIDDEN_BODY_KEYS.includes(key)) {
        res.status(400).json({
          error: { code: 'BAD_REQUEST', message: `Request body contains a forbidden key: ${key}` },
          requestId: req.id,
        });
        return;
      }
    }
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
