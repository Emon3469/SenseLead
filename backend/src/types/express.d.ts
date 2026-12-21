/**
 * Express type augmentation so `req.user` and `req.id` are strongly typed.
 */
import type { UserRole } from '../domain/enums.js';

export interface AuthenticatedUser {
  id: string;
  email: string;
  role: UserRole;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: AuthenticatedUser;
      /** Correlation id attached to every request and log line. */
      id?: string;
    }
  }
}

export {};
