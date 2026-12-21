/**
 * Auth controller — HTTP layer for authentication.
 */
import type { Request, Response } from 'express';
import type { AuthService} from '../services/auth/auth.service.js';
import { type RequestContext } from '../services/auth/auth.service.js';
import { asyncRoute } from '../middleware/error-handler.js';
import { UnauthenticatedError } from '../utils/errors.js';
import type { LoginDto, RegisterDto } from '../dto/index.js';

function requestContext(req: Request): RequestContext {
  return {
    ip: req.ip ?? null,
    userAgent: (req.headers['user-agent'] as string | undefined)?.slice(0, 500) ?? null,
  };
}

export function createAuthController(service: AuthService) {
  return {
    register: asyncRoute(async (req: Request, res: Response) => {
      const dto = req.body as RegisterDto;
      const result = await service.register(dto, requestContext(req));
      res.status(201).json({ data: result });
    }),

    login: asyncRoute(async (req: Request, res: Response) => {
      const dto = req.body as LoginDto;
      const result = await service.login(dto, requestContext(req));
      res.status(200).json({ data: result });
    }),

    refresh: asyncRoute(async (req: Request, res: Response) => {
      const { refreshToken } = req.body as { refreshToken: string };
      const tokens = await service.refresh(refreshToken, requestContext(req));
      res.status(200).json({ data: tokens });
    }),

    logout: asyncRoute(async (req: Request, res: Response) => {
      const { refreshToken } = req.body as { refreshToken?: string };
      if (!refreshToken) {
        throw new UnauthenticatedError('Refresh token is required');
      }
      await service.logout(refreshToken);
      res.status(204).send();
    }),

    logoutAll: asyncRoute(async (req: Request, res: Response) => {
      await service.logoutAll(req.user!.id);
      res.status(204).send();
    }),

    me: asyncRoute(async (req: Request, res: Response) => {
      res.status(200).json({ data: { id: req.user!.id, email: req.user!.email, role: req.user!.role } });
    }),

    sessions: asyncRoute(async (req: Request, res: Response) => {
      const sessions = await service.listSessions(req.user!.id);
      res.status(200).json({ data: sessions });
    }),
  };
}

export type AuthController = ReturnType<typeof createAuthController>;
