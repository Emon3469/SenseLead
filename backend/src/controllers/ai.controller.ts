/**
 * AI controller — HTTP layer for analysis, approvals and analysis history.
 */
import type { Request, Response } from 'express';
import type { AiService } from '../services/ai/ai.service.js';
import { asyncRoute } from '../middleware/error-handler.js';
import { Activity } from '../models/activity.model.js';
import { AiAnalysis } from '../models/ai-analysis.model.js';
import { Lead } from '../models/lead.model.js';
import { paginate } from '../utils/pagination.js';
import type { AnalysisQueryDto, ApprovalDto } from '../dto/index.js';
import { NotFoundError } from '../utils/errors.js';

export function createAiController(service: AiService) {
  return {
    analyze: asyncRoute(async (req: Request, res: Response) => {
      const dto = req.body as { skipEnrichment?: boolean; force?: boolean };
      const result = await service.analyzeLead({
        leadId: req.params.id!,
        ownerId: req.user!.id,
        skipEnrichment: dto.skipEnrichment ?? false,
      });
      res.status(200).json({ data: result });
    }),

    listApprovals: asyncRoute(async (req: Request, res: Response) => {
      const pending = await service.listPendingApprovals(req.user!.id);
      res.status(200).json({ data: pending, meta: { count: pending.length } });
    }),

    resolveApproval: asyncRoute(async (req: Request, res: Response) => {
      const dto = req.body as ApprovalDto;
      const result = await service.resolveApproval({
        analysisId: req.params.analysisId!,
        reviewerId: req.user!.id,
        reviewerEmail: req.user!.email,
        action: dto.action,
        finalCategory: dto.finalCategory,
        note: dto.note,
      });
      res.status(200).json({ data: result });
    }),

    listAnalyses: asyncRoute(async (req: Request, res: Response) => {
      const query = req.query as unknown as AnalysisQueryDto;
      const filter: Record<string, unknown> = { ownerId: req.user!.id };
      if (query.status) filter.status = query.status;
      if (query.leadId) filter.leadId = query.leadId;

      const skip = (query.page - 1) * query.limit;
      const [items, total] = await Promise.all([
        AiAnalysis.find(filter)
          .sort({ createdAt: -1 })
          .skip(skip)
          .limit(query.limit)
          .populate('leadId', 'name email company status')
          .lean()
          .exec(),
        AiAnalysis.countDocuments(filter).exec(),
      ]);

      res.status(200).json({ data: items, meta: paginate(items, query, total).meta });
    }),

    getAnalysis: asyncRoute(async (req: Request, res: Response) => {
      const analysis = await AiAnalysis.findOne({
        _id: req.params.analysisId,
        ownerId: req.user!.id,
      })
        .lean()
        .exec();
      if (!analysis) throw new NotFoundError('AI analysis');
      res.status(200).json({ data: analysis });
    }),

    timeline: asyncRoute(async (req: Request, res: Response) => {
      // Enforce tenant ownership so one user cannot read another user's lead activity.
      const lead = await Lead.findOne({
        _id: req.params.id,
        ownerId: req.user!.id,
      })
        .select('_id')
        .lean()
        .exec();
      if (!lead) throw new NotFoundError('Lead');

      const activities = await Activity.find({ leadId: lead._id })
        .sort({ createdAt: -1 })
        .limit(200)
        .lean()
        .exec();
      res.status(200).json({ data: activities });
    }),

    /**
     * Reports how well the model has performed against this owner's own
     * human decisions.
     *
     * This is the feedback loop that makes the scoring model accountable: if
     * reviewers keep overriding one category, the report says so.
     */
    calibration: asyncRoute(async (req: Request, res: Response) => {
      const days = req.query.days ? Number(req.query.days) : undefined;
      const since =
        typeof days === 'number' && Number.isFinite(days) && days > 0
          ? new Date(Date.now() - days * 86_400_000)
          : undefined;
      const report = await service.calibrationReport(req.user!.id, since);
      res.status(200).json({ data: report });
    }),
  };
}

export type AiController = ReturnType<typeof createAiController>;
