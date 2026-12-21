/**
 * Centralized Zod request validation.
 *
 * A single middleware validates `body`, `query` and `params` against a schema
 * and replaces the raw values with the parsed (coerced, defaulted, stripped)
 * result. Handlers therefore always receive fully typed, trusted input.
 */
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { ZodError, type ZodTypeAny } from 'zod';
import { ValidationError } from '../utils/errors.js';

export interface ValidationTargets {
  body?: ZodTypeAny;
  query?: ZodTypeAny;
  params?: ZodTypeAny;
}

function formatZodError(error: ZodError): { field: string; message: string; code: string }[] {
  return error.issues.map((issue) => ({
    field: issue.path.join('.') || '(root)',
    message: issue.message,
    code: issue.code,
  }));
}

export function validate(targets: ValidationTargets): RequestHandler {
  return (req: Request, _res: Response, next: NextFunction) => {
    try {
      if (targets.body) {
        req.body = targets.body.parse(req.body ?? {});
      }
      if (targets.query) {
        // `req.query` is a getter in Express 5; assign defensively.
        const parsedQuery = targets.query.parse(req.query ?? {});
        Object.defineProperty(req, 'query', {
          value: parsedQuery,
          writable: true,
          configurable: true,
        });
      }
      if (targets.params) {
        const parsedParams = targets.params.parse(req.params ?? {});
        Object.defineProperty(req, 'params', {
          value: parsedParams,
          writable: true,
          configurable: true,
        });
      }
      next();
    } catch (error) {
      if (error instanceof ZodError) {
        next(new ValidationError('Request validation failed', formatZodError(error)));
        return;
      }
      next(error);
    }
  };
}
