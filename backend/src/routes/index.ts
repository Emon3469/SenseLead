/**
 * Route definitions.
 *
 * Controllers stay thin; every route declares its own validation schema so
 * that the contract for each endpoint is visible in one place.
 */
import { Router } from 'express';
import type { Request, Response } from 'express';
import { validate } from '../middleware/validate.js';
import { requireAuth, requireRole } from '../middleware/auth.js';
import { createAuthController } from '../controllers/auth.controller.js';
import { createLeadController } from '../controllers/lead.controller.js';
import { createAiController } from '../controllers/ai.controller.js';
import { createAdminController } from '../controllers/admin.controller.js';
import type { AuthService } from '../services/auth/auth.service.js';
import type { LeadService } from '../services/lead/lead.service.js';
import type { AiService } from '../services/ai/ai.service.js';
import type { EnrichmentService } from '../services/enrichment/enrichment.service.js';
import {
  analysisIdParamSchema,
  analyzeLeadSchema,
  approvalSchema,
  createLeadSchema,
  leadIdParamSchema,
  listAnalysesQuerySchema,
  listLeadsQuerySchema,
  loginSchema,
  refreshSchema,
  registerSchema,
  updateLeadSchema,
  updateStatusSchema,
} from '../dto/index.js';

export interface RouterDeps {
  authService: AuthService;
  leadService: LeadService;
  aiService: AiService;
  enrichmentService: EnrichmentService;
}

export function buildRouter(deps: RouterDeps): Router {
  const router = Router();
  const authController = createAuthController(deps.authService);
  const leadController = createLeadController(deps.leadService);
  const aiController = createAiController(deps.aiService);
  const adminController = createAdminController(deps.leadService);

  // ── Health (public) ────────────────────────────────────────────────────
  router.get('/health', (_req: Request, res: Response) => {
    res.status(200).json({
      status: 'ok',
      service: 'leadforge-ai',
      uptimeSeconds: Math.round(process.uptime()),
      timestamp: new Date().toISOString(),
    });
  });

  // ── Auth ──────────────────────────────────────────────────────────────
  router.post('/auth/register', validate({ body: registerSchema }), authController.register);
  router.post('/auth/login', validate({ body: loginSchema }), authController.login);
  router.post('/auth/refresh', validate({ body: refreshSchema }), authController.refresh);
  router.post('/auth/logout', validate({ body: refreshSchema }), authController.logout);
  router.post('/auth/logout-all', requireAuth, authController.logoutAll);
  router.get('/auth/me', requireAuth, authController.me);
  router.get('/auth/sessions', requireAuth, authController.sessions);

  // ── Leads ─────────────────────────────────────────────────────────────
  router.get('/leads', requireAuth, validate({ query: listLeadsQuerySchema }), leadController.list);
  router.post('/leads', requireAuth, validate({ body: createLeadSchema }), leadController.create);
  router.get('/leads/stats', requireAuth, leadController.stats);
  router.get(
    '/leads/:id',
    requireAuth,
    validate({ params: leadIdParamSchema }),
    leadController.getById,
  );
  router.patch(
    '/leads/:id',
    requireAuth,
    validate({ params: leadIdParamSchema, body: updateLeadSchema }),
    leadController.update,
  );
  router.delete(
    '/leads/:id',
    requireAuth,
    validate({ params: leadIdParamSchema }),
    leadController.remove,
  );
  router.post(
    '/leads/:id/restore',
    requireAuth,
    validate({ params: leadIdParamSchema }),
    leadController.restore,
  );
  router.patch(
    '/leads/:id/status',
    requireAuth,
    validate({ params: leadIdParamSchema, body: updateStatusSchema }),
    leadController.updateStatus,
  );
  router.get(
    '/leads/:id/timeline',
    requireAuth,
    validate({ params: leadIdParamSchema }),
    aiController.timeline,
  );
  router.post(
    '/leads/:id/analyze',
    requireAuth,
    validate({ params: leadIdParamSchema, body: analyzeLeadSchema }),
    aiController.analyze,
  );

  // ── AI ────────────────────────────────────────────────────────────────
  router.get('/ai/approvals', requireAuth, aiController.listApprovals);
  router.get(
    '/ai/analyses',
    requireAuth,
    validate({ query: listAnalysesQuerySchema }),
    aiController.listAnalyses,
  );
  router.get(
    '/ai/analyses/:analysisId',
    requireAuth,
    validate({ params: analysisIdParamSchema }),
    aiController.getAnalysis,
  );
  router.post(
    '/ai/analyses/:analysisId/decision',
    requireAuth,
    validate({ params: analysisIdParamSchema, body: approvalSchema }),
    aiController.resolveApproval,
  );
  router.get('/ai/calibration', requireAuth, aiController.calibration);

  // ── Admin ─────────────────────────────────────────────────────────────
  router.get('/admin/leads', requireAuth, requireRole('Admin'), adminController.listAllLeads);
  router.get(
    '/admin/leads/:id',
    requireAuth,
    requireRole('Admin'),
    validate({ params: leadIdParamSchema }),
    adminController.getAnyLead,
  );

  return router;
}
