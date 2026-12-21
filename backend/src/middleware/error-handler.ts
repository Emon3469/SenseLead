/**
 * Central error-handling middleware.
 *
 * Expected (`AppError`) failures are returned with their stable error code.
 * Unexpected failures are logged with a full stack and reported as a generic
 * 500 so that internal details never reach the client.
 */
import type { NextFunction, Request, Response } from 'express';
import { ZodError } from 'zod';
import mongoose from 'mongoose';
import { config } from '../config/index.js';
import { childLogger } from '../config/logger.js';
import { isAppError } from '../utils/errors.js';

const log = childLogger('error');

/** Maps common Mongo/Mongoose driver errors onto our HTTP error contract. */
function translateDriverError(error: unknown): { status: number; code: string; message: string } | null {
  if (error instanceof mongoose.Error.ValidationError) {
    return {
      status: 422,
      code: 'VALIDATION_ERROR',
      message: 'Document validation failed',
    };
  }
  if (error instanceof mongoose.Error.CastError) {
    return { status: 400, code: 'BAD_REQUEST', message: `Invalid value for field "${error.path}"` };
  }
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = (error as { code: unknown }).code;
    if (code === 11000) {
      const keys = Object.keys((error as { keyPattern?: object }).keyPattern ?? {});
      return {
        status: 409,
        code: 'CONFLICT',
        message: `Duplicate value for ${keys.join(', ') || 'unique field'}`,
      };
    }
    if (code === 112 || code === 'TransactionAborted' || code === 'TransientTransactionError') {
      return {
        status: 503,
        code: 'TRANSACTION_FAILED',
        message: 'The write conflicted with another operation; please retry',
      };
    }
  }
  return null;
}

export function notFoundHandler(req: Request, res: Response): void {
  res.status(404).json({
    error: {
      code: 'NOT_FOUND',
      message: `Route ${req.method} ${req.originalUrl} does not exist`,
    },
    // Every error response carries the correlation id, so a client report can
    // always be traced to a log line — including for an unrouted path.
    requestId: req.id,
  });
}

export function errorHandler(
  error: unknown,
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  if (res.headersSent) {
    next(error);
    return;
  }

  const requestId = req.id;

  if (error instanceof ZodError) {
    res.status(422).json({
      error: {
        code: 'VALIDATION_ERROR',
        message: 'Request validation failed',
        details: error.issues.map((issue) => ({
          field: issue.path.join('.') || '(root)',
          message: issue.message,
        })),
      },
    });
    return;
  }

  if (isAppError(error)) {
    if (error.statusCode >= 500) {
      log.error({ err: error, requestId, path: req.originalUrl }, 'Request failed');
    } else {
      log.warn(
        { code: error.code, statusCode: error.statusCode, requestId, path: req.originalUrl },
        error.message,
      );
    }
    res.status(error.statusCode).json({ ...error.toJSON(), requestId });
    return;
  }

  const translated = translateDriverError(error);
  if (translated) {
    log.warn({ err: error, requestId, path: req.originalUrl }, translated.message);
    res.status(translated.status).json({
      error: { code: translated.code, message: translated.message },
      requestId,
    });
    return;
  }

  log.error({ err: error, requestId, path: req.originalUrl }, 'Unhandled error');
  res.status(500).json({
    error: {
      code: 'INTERNAL_ERROR',
      message: 'An unexpected error occurred',
      ...(config.isProduction ? {} : { debug: (error as Error)?.message }),
    },
    requestId,
  });
}

/**
 * Wraps an async route handler so rejected promises reach `errorHandler`.
 * Express 4 does not do this on its own.
 */
export function asyncRoute<T extends (req: Request, res: Response, next: NextFunction) => Promise<unknown>>(
  handler: T,
) {
  return (req: Request, res: Response, next: NextFunction): void => {
    void Promise.resolve(handler(req, res, next)).catch(next);
  };
}
