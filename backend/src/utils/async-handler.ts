/**
 * Async-handler wrapper.
 *
 * Express 4 does not forward rejected promises to the error middleware, so every
 * async route handler must be wrapped in this helper.
 */
import type { NextFunction, Request, RequestHandler, Response } from 'express';

export function asyncHandler<
  P = Record<string, string>,
  ResBody = unknown,
  ReqBody = unknown,
  ReqQuery = unknown,
>(
  handler: (
    req: Request<P, ResBody, ReqBody, ReqQuery>,
    res: Response<ResBody>,
    next: NextFunction,
  ) => Promise<unknown>,
): RequestHandler<P, ResBody, ReqBody, ReqQuery> {
  return (req, res, next) => {
    Promise.resolve(handler(req as never, res as never, next)).catch(next);
  };
}
