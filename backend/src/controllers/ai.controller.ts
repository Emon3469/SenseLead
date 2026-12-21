/**
 * AI controller — HTTP layer for analysis, approvals and analysis history.
 */
import type { Request, Response } from 'express';
import type { AiService } from '../services/ai/ai.service.js';
import { asyncRoute } from '../middleware/error-handler.js';
import { Activity } from '../models/activity.model.js';
import { AiAnalysis } from '../models/ai-analysis.model.js';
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
      const activities = await Activity.find({ leadId: req.params.id })
        .sort({ createdAt: -1 })
        .limit(200)
        .lean()
        .exec();
      res.status(200).json({ data: activities });
    }),
  };
}

export type AiController = ReturnType<typeof createAiController>;
