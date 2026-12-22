/**
 * Lead controller — HTTP layer for lead CRUD and workflow.
 */
import type { Request, Response } from 'express';
import type { LeadService} from '../services/lead/lead.service.js';
import { type Actor } from '../services/lead/lead.service.js';
import { asyncRoute } from '../middleware/error-handler.js';
import type {
  CreateLeadDto,
  ListLeadsQueryDto,
  UpdateLeadDto,
} from '../dto/index.js';
import { LEAD_STATUSES, isValidStatusTransition, type LeadStatus } from '../domain/enums.js';
import { ValidationError } from '../utils/errors.js';
import {
  assessEnrichmentFreshness,
  assessScoreFreshness,
  decayScore,
} from '../services/lead/freshness.service.js';
import type { LeadDocument } from '../models/lead.model.js';

function withFreshness(lead: LeadDocument) {
  const json = typeof lead.toJSON === 'function' ? lead.toJSON() : lead;
  const scoreFreshness = assessScoreFreshness(lead.lastAnalyzedAt, lead.category);
  const enrichmentFreshness = assessEnrichmentFreshness(lead.enrichment);
  const decayedScore =
    typeof lead.score === 'number'
      ? Math.round(decayScore(lead.score, scoreFreshness.ageDays, 0.7) * 10_000) / 10_000
      : null;
  return {
    ...json,
    freshness: {
      score: scoreFreshness,
      enrichment: enrichmentFreshness,
      decayedScore,
    },
  };
}

function actorFrom(req: Request): Actor {
  return {
    id: req.user!.id,
    email: req.user!.email,
    ip: req.ip ?? null,
    userAgent: (req.headers['user-agent'] as string | undefined)?.slice(0, 500) ?? null,
  };
}

export function createLeadController(service: LeadService) {
  return {
    list: asyncRoute(async (req: Request, res: Response) => {
      const query = req.query as unknown as ListLeadsQueryDto;
      const result = await service.list(req.user!.id, query);
      res.status(200).json({ data: result.items.map(withFreshness), meta: result.meta });
    }),

    getById: asyncRoute(async (req: Request, res: Response) => {
      const lead = await service.getById(req.user!.id, req.params.id!);
      res.status(200).json({ data: withFreshness(lead) });
    }),

    create: asyncRoute(async (req: Request, res: Response) => {
      const dto = req.body as CreateLeadDto;
      const lead = await service.create(req.user!.id, dto, actorFrom(req));
      res.status(201).json({ data: lead });
    }),

    update: asyncRoute(async (req: Request, res: Response) => {
      const dto = req.body as UpdateLeadDto;
      const lead = await service.update(req.user!.id, req.params.id!, dto, actorFrom(req));
      res.status(200).json({ data: lead });
    }),

    remove: asyncRoute(async (req: Request, res: Response) => {
      await service.softDelete(req.user!.id, req.params.id!, actorFrom(req));
      res.status(204).send();
    }),

    restore: asyncRoute(async (req: Request, res: Response) => {
      const lead = await service.restore(req.user!.id, req.params.id!, actorFrom(req));
      res.status(200).json({ data: lead });
    }),

    updateStatus: asyncRoute(async (req: Request, res: Response) => {
      const { status, reason } = req.body as { status: LeadStatus; reason?: string };
      const lead = await service.getById(req.user!.id, req.params.id!);
      const previous = lead.status;

      if (!LEAD_STATUSES.includes(status)) {
        throw new ValidationError(`status must be one of ${LEAD_STATUSES.join(', ')}`);
      }
      if (previous === status) {
        throw new ValidationError(`Lead is already in status "${status}"`);
      }
      if (!isValidStatusTransition(previous, status)) {
        throw new ValidationError(
          `Cannot move a lead from "${previous}" to "${status}"`,
          { from: previous, to: status },
        );
      }

      lead.status = status;
      await lead.save();

      await service.recordActivity({
        leadId: String(lead._id),
        actor: actorFrom(req),
        type: 'lead.status_changed',
        message: `Status changed from ${previous} to ${status}.${reason ? ` Reason: ${reason}` : ''}`,
        changes: { status: { from: previous, to: status } },
      });

      res.status(200).json({ data: lead });
    }),

    stats: asyncRoute(async (req: Request, res: Response) => {
      const stats = await service.stats(req.user!.id);
      res.status(200).json({ data: stats });
    }),
  };
}

export type LeadController = ReturnType<typeof createLeadController>;
