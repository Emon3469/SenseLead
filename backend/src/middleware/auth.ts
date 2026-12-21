/**
 * Authentication & authorization middleware.
 *
 * Two token types are issued:
 *  - Access token: short-lived JWT, sent with every API call.
 *  - Refresh token: long-lived opaque token, stored hashed, used only at
 *    `/auth/refresh` and rotated on every use.
 */
import type { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import type { SignOptions } from 'jsonwebtoken';
import { config } from '../config/index.js';
import { childLogger } from '../config/logger.js';
import { User, type UserDocument } from '../models/user.model.js';
import { ForbiddenError, UnauthenticatedError } from '../utils/errors.js';
import type { AuthenticatedUser } from '../types/express.d.js';

const log = childLogger('auth');

export interface AccessTokenPayload {
  sub: string;
  email: string;
  role: string;
  type: 'access';
}

export function signAccessToken(user: Pick<UserDocument, '_id' | 'email' | 'role'>): string {
  const payload: AccessTokenPayload = {
    sub: String(user._id),
    email: user.email,
    role: user.role,
    type: 'access',
  };
  return jwt.sign(payload, config.auth.accessSecret, {
    // `expiresIn` is typed as a template-literal union by @types/jsonwebtoken.
    expiresIn: config.auth.accessTtl as SignOptions['expiresIn'],
    issuer: config.auth.issuer,
    audience: config.auth.audience,
  });
}

export function verifyAccessToken(token: string): AccessTokenPayload {
  try {
    const decoded = jwt.verify(token, config.auth.accessSecret, {
      issuer: config.auth.issuer,
      audience: config.auth.audience,
    }) as AccessTokenPayload;

    if (decoded.type !== 'access') {
      throw new UnauthenticatedError('Invalid token type', 'TOKEN_INVALID');
    }
    return decoded;
  } catch (error) {
    if (error instanceof jwt.TokenExpiredError) {
      throw new UnauthenticatedError('Access token has expired', 'TOKEN_EXPIRED');
    }
    if (error instanceof UnauthenticatedError) throw error;
    throw new UnauthenticatedError('Invalid access token', 'TOKEN_INVALID');
  }
}

function extractBearerToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (header && header.startsWith('Bearer ')) {
    const token = header.slice(7).trim();
    return token.length > 0 ? token : null;
  }
  // Fall back to an httpOnly cookie (used by the browser client).
  const cookieToken = (req as Request & { cookies?: Record<string, string> }).cookies?.accessToken;
  return cookieToken ?? null;
}

/**
 * Requires a valid access token. Attaches the authenticated principal to
 * `req.user`. Fails with 401 when the token is missing/invalid and with 403
 * when the referenced account has been deactivated.
 */
export async function requireAuth(
  req: Request,
  _res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const token = extractBearerToken(req);
    if (!token) {
      throw new UnauthenticatedError('Authentication required');
    }

    const payload = verifyAccessToken(token);
    const user = await User.findById(payload.sub).select('+passwordHash').exec();

    if (!user) {
      throw new UnauthenticatedError('Account no longer exists', 'TOKEN_INVALID');
    }
    if (!user.isActive) {
      throw new ForbiddenError('This account has been deactivated');
    }

    const principal: AuthenticatedUser = {
      id: String(user._id),
      email: user.email,
      role: user.role,
    };
    req.user = principal;
    next();
  } catch (error) {
    next(error);
  }
}

/**
 * Restricts a route to the given roles.
 * Must run after `requireAuth`.
 */
export function requireRole(...roles: Array<AuthenticatedUser['role']>) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.user) {
      next(new UnauthenticatedError('Authentication required'));
      return;
    }
    if (!roles.includes(req.user.role)) {
      log.warn({ role: req.user.role, required: roles }, 'Role check failed');
      next(new ForbiddenError(`This action requires one of the following roles: ${roles.join(', ')}`));
      return;
    }
    next();
  };
}

/**
 * Allows a route to run anonymously but, when a token IS present, populates
 * `req.user` if it is valid. Used for read endpoints that behave differently
 * for signed-in users without ever rejecting anonymous callers.
 */
export async function optionalAuth(
  req: Request,
  _res: Response,
  next: NextFunction,
): Promise<void> {
  const token = extractBearerToken(req);
  if (!token) {
    next();
    return;
  }
  try {
    const payload = verifyAccessToken(token);
    const user = await User.findById(payload.sub).exec();
    if (user?.isActive) {
      req.user = { id: String(user._id), email: user.email, role: user.role };
    }
  } catch {
    // An invalid token on an optional route is simply ignored.
  }
  next();
}
