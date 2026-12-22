/**
 * AI analysis service — application-level orchestration.
 *
 * This is the layer that:
 *  - enriches the lead (via the enrichment service) before scoring
 *  - runs the pipeline
 *  - persists the analysis, updates the lead and writes the audit trail
 *    inside a single MongoDB transaction
 *  - exposes the HITL approval queue and its resume path
 */
import { childLogger } from '../../config/logger.js';
import { withTransaction } from '../../infra/database.js';
import { Activity } from '../../models/activity.model.js';
import { AiAnalysis, type AiAnalysisAttrs } from '../../models/ai-analysis.model.js';
import { Lead } from '../../models/lead.model.js';
import type { LeadCategory } from '../../domain/enums.js';
import type { EnrichmentService } from '../enrichment/enrichment.service.js';
import { runAnalysisPipeline, scoreForAnalysis, type PipelineState } from './ai-pipeline.js';
import { categoryToScore } from './schemas/lead-analysis.schema.js';
import type { LlmProvider } from './llm/llm-provider.js';
import type { VectorStore } from './rag/retriever.js';
import { NotFoundError, ValidationError } from '../../utils/errors.js';
import {
  buildCalibrationReport,
  type CalibrationReport,
  type HumanDecision,
} from './calibration/calibration.service.js';

const log = childLogger('ai-service');

export interface AnalyzeLeadInput {
  leadId: string;
  ownerId: string;
  /** Skip the enrichment step (used when enrichment was already performed). */
  skipEnrichment?: boolean;
}

export interface AnalyzeLeadResult {
  analysisId: string;
  outcome: PipelineState['outcome'];
  category: LeadCategory | null;
  confidence: number | null;
  score: number | null;
  summary: string | null;
  nextAction: string | null;
  reasons: string[];
  requiresApproval: boolean;
  approvalReason: string | null;
  applied: boolean;
  guardrails: AiAnalysisAttrs['guardrails'];
  policy: AiAnalysisAttrs['policy'];
  dataQuality: AiAnalysisAttrs['dataQuality'];
  /** Structured BANT-style evidence extracted by the model. */
  signals: AiAnalysisAttrs['signals'];
  /** Caveats the model raised about the lead or the classification. */
  risks: string[];
  /** Field-level provenance for the verdict. */
  evidence: AiAnalysisAttrs['evidence'];
  latencyMs: number;
  error?: string | null;
}

export interface ApprovalInput {
  analysisId: string;
  reviewerId: string;
  reviewerEmail: string;
  action: 'approve' | 'edit' | 'deny';
  finalCategory?: LeadCategory;
  note?: string;
}

export class AiService {
  constructor(
    private readonly deps: {
      llm: LlmProvider;
      retriever: VectorStore;
      enrichment: EnrichmentService;
    },
  ) {}

  /**
   * Runs the full analysis for a lead.
   *
   * When `enrichment` is skipped the lead's stored enrichment is reused.'
   */
  async analyzeLead(input: AnalyzeLeadInput): Promise<AnalyzeLeadResult> {
    const lead = await Lead.findOne({
      _id: input.leadId,
      ownerId: input.ownerId,
      isDeleted: false,
    }).exec();

    if (!lead) {
      throw new NotFoundError('Lead');
    }

    // ── Enrichment (node 2) ─────────────────────────────────────────────
    let enrichment = lead.enrichment ?? null;
    let enrichmentFailed = false;

    if (!input.skipEnrichment) {
      const outcome = await this.deps.enrichment.enrichLead({
        email: lead.email,
        company: lead.company ?? undefined,
        fullName: lead.name,
      });
      enrichment = outcome.data;
      enrichmentFailed = outcome.degraded;
    }

    // ── Pipeline (nodes 1, 3, 4, 5, 6) ─────────────────────────────────
    const state = await runAnalysisPipeline(
      {
        leadId: String(lead._id),
        ownerId: input.ownerId,
        name: lead.name,
        email: lead.email,
        phone: lead.phone,
        company: lead.company,
        title: lead.title,
        message: lead.message,
        previousCategory: lead.category,
        previousScore: lead.score,
        enrichment,
      },
      {
        llm: this.deps.llm,
        retriever: this.deps.retriever,
      },
    );

    // ── Persist (node 7) ────────────────────────────────────────────────
    const analysisId = await this.persistAnalysis(state, {
      enrichmentFailed,
      previousCategory: lead.category,
    });

    return {
      analysisId,
      outcome: state.outcome,
      category: state.analysis?.category ?? null,
      confidence: state.analysis?.confidence ?? null,
      score: state.analysis ? scoreForAnalysis(state.analysis) : null,
      summary: state.analysis?.summary ?? null,
      nextAction: state.analysis?.nextAction ?? null,
      reasons: state.analysis?.reasons ?? [],
      requiresApproval: state.outcome === 'pending_approval',
      approvalReason: state.hitl.reason,
      applied: state.outcome === 'completed',
      guardrails: {
        schemaValid: state.guardrails.schemaValid,
        confidenceOk: state.guardrails.confidenceOk,
        injectionDetected: state.guardrails.injectionDetected,
        piiDetected: state.guardrails.piiDetected,
        grounded: state.guardrails.grounded,
        violations: state.guardrails.violations,
      },
      policy: {
        decision: state.policy.decision,
        reason: state.policy.reason,
        triggeredRules: state.policy.triggeredRules,
      },
      dataQuality: state.dataQuality,
      signals: {
        budget: state.analysis?.signals?.budget ?? null,
        authority: state.analysis?.signals?.authority ?? null,
        need: state.analysis?.signals?.need ?? null,
        timeline: state.analysis?.signals?.timeline ?? null,
        fit: state.analysis?.signals?.fit ?? null,
      },
      risks: state.analysis?.risks ?? [],
      evidence: state.evidence,
      latencyMs: state.latencyMs,
      error: state.error,
    };
  }

  /**
   * Writes the analysis, applies it to the lead (when policy allows) and
   * records the audit trail — all inside one transaction.
   */
  private async persistAnalysis(
    state: PipelineState,
    context: { enrichmentFailed: boolean; previousCategory: LeadCategory | null },
  ): Promise<string> {
    const statusMap: Record<PipelineState['outcome'], AiAnalysisAttrs['status']> = {
      completed: 'completed',
      pending_approval: 'pending_approval',
      rejected: 'rejected',
      failed: 'failed',
    };

    const { result } = await withTransaction(async (session) => {
      const analysis = new AiAnalysis({
        leadId: state.leadId,
        ownerId: state.ownerId,
        status: statusMap[state.outcome],
        provider: state.provider,
        model: state.model,
        promptVersion: state.promptVersion,
        category: state.analysis?.category ?? null,
        confidence: state.analysis?.confidence ?? null,
        score: state.analysis ? scoreForAnalysis(state.analysis) : null,
        summary: state.analysis?.summary ?? null,
        nextAction: state.analysis?.nextAction ?? null,
        reasons: state.analysis?.reasons ?? [],
        sources: state.chunks.map((chunk) => `${chunk.title} [${chunk.source}]`),
        signals: {
          budget: state.analysis?.signals?.budget ?? null,
          authority: state.analysis?.signals?.authority ?? null,
          need: state.analysis?.signals?.need ?? null,
          timeline: state.analysis?.signals?.timeline ?? null,
          fit: state.analysis?.signals?.fit ?? null,
        },
        risks: state.analysis?.risks ?? [],
        evidence: state.evidence,
        inputSnapshot: state.inputSnapshot,
        rawOutput: state.rawOutput ?? null,
        guardrails: {
          schemaValid: state.guardrails.schemaValid,
          confidenceOk: state.guardrails.confidenceOk,
          injectionDetected: state.guardrails.injectionDetected,
          piiDetected: state.guardrails.piiDetected,
          grounded: state.guardrails.grounded,
          violations: state.guardrails.violations,
        },
        policy: {
          decision: state.policy.decision,
          reason: state.policy.reason,
          triggeredRules: state.policy.triggeredRules,
        },
        dataQuality: state.dataQuality,
        requiresApproval: state.outcome === 'pending_approval',
        approvalReason: state.hitl.reason,
        humanOverride: {
          action: null,
          reviewerId: null,
          reviewerEmail: null,
          finalCategory: null,
          note: null,
          at: null,
        },
        tokenUsage: {
          promptTokens: state.usage.promptTokens,
          completionTokens: state.usage.completionTokens,
          totalTokens: state.usage.totalTokens,
        },
        latencyMs: state.latencyMs,
        error: state.error ?? null,
      });

      await analysis.save({ session });

      const leadUpdate: Record<string, unknown> = {
        enrichment: state.enrichment,
        lastAnalyzedAt: new Date(),
        aiModel: state.model,
        aiProvider: state.provider,
        promptVersion: state.promptVersion,
      };

      if (state.outcome === 'completed' && state.analysis) {
        leadUpdate.category = state.analysis.category;
        leadUpdate.confidence = state.analysis.confidence;
        leadUpdate.score = scoreForAnalysis(state.analysis);
        leadUpdate.summary = state.analysis.summary;
        leadUpdate.nextAction = state.analysis.nextAction;
        leadUpdate.reasons = state.analysis.reasons;
      }

      await Lead.updateOne({ _id: state.leadId }, { $set: leadUpdate }, { session }).exec();

      await Activity.create(
        [
          {
            leadId: state.leadId,
            actorId: state.ownerId,
            actorEmail: null,
            type: 'ai.analysis_started',
            message: `AI analysis started (${state.provider}/${state.model}).`,
            metadata: { promptVersion: state.promptVersion },
          },
          {
            leadId: state.leadId,
            actorId: state.ownerId,
            actorEmail: null,
            type:
              state.outcome === 'completed'
                ? 'ai.analysis_completed'
                : state.outcome === 'pending_approval'
                  ? 'ai.approval_requested'
                  : state.outcome === 'rejected'
                    ? 'ai.analysis_rejected'
                    : 'ai.analysis_started',
            message:
              state.outcome === 'completed'
                ? `AI classified the lead as ${state.analysis?.category} (confidence ${state.analysis?.confidence ?? 'n/a'}).`
                : state.outcome === 'pending_approval'
                  ? `AI verdict of ${state.analysis?.category ?? 'unknown'} requires human approval.`
                  : state.outcome === 'rejected'
                    ? `AI verdict rejected: ${state.hitl.reason ?? 'policy violation'}.`
                    : `AI analysis failed: ${state.error ?? 'unknown error'}`,
            changes:
              state.outcome === 'completed' && state.analysis
                ? {
                    category: {
                      from: context.previousCategory,
                      to: state.analysis.category,
                    },
                  }
                : null,
            metadata: {
              analysisId: String(analysis._id),
              outcome: state.outcome,
              violations: state.guardrails.violations,
              latencyMs: state.latencyMs,
            },
          },
        ],
        { session },
      );

      return { id: String(analysis._id) };
    });

    log.info(
      { leadId: state.leadId, outcome: state.outcome, latencyMs: state.latencyMs },
      'AI analysis persisted',
    );
    return result.id;
  }

  /**
   * Handles a human decision on a pending analysis and resumes the workflow:
   * the approved (or edited) verdict is applied to the lead inside a transaction.
   */
  async resolveApproval(input: ApprovalInput): Promise<AnalyzeLeadResult> {
    // Scope the lookup to the owner so that one user cannot approve, deny or
    // override another user's AI verdict by guessing an analysis id.
    const analysis = await AiAnalysis.findOne({
      _id: input.analysisId,
      ownerId: input.reviewerId,
    }).exec();
    if (!analysis) {
      throw new NotFoundError('AI analysis');
    }
    if (analysis.status !== 'pending_approval') {
      throw new ValidationError('This analysis is not awaiting approval');
    }

    const lead = await Lead.findOne({
      _id: analysis.leadId,
      ownerId: input.reviewerId,
      isDeleted: false,
    }).exec();
    if (!lead) {
      throw new NotFoundError('Lead');
    }

    const now = new Date();
    const finalCategory =
      input.action === 'edit'
        ? (input.finalCategory as LeadCategory)
        : input.action === 'approve'
          ? analysis.category
          : null;

    if (input.action === 'edit' && !finalCategory) {
      throw new ValidationError('A finalCategory is required when editing an analysis');
    }

    const { result } = await withTransaction(async (session) => {
      analysis.humanOverride = {
        action: input.action === 'approve' ? 'approved' : input.action === 'edit' ? 'edited' : 'denied',
        reviewerId: input.reviewerId as never,
        reviewerEmail: input.reviewerEmail,
        finalCategory,
        note: input.note ?? null,
        at: now,
      };

      const leadUpdate: Record<string, unknown> = {};

      if (input.action === 'deny') {
        analysis.status = 'rejected';
      } else {
        analysis.status = 'completed';
        leadUpdate.category = finalCategory;
        leadUpdate.confidence = analysis.confidence;
        leadUpdate.score = finalCategory ? categoryToScore(finalCategory) : analysis.score;
        leadUpdate.summary = analysis.summary;
        leadUpdate.nextAction = analysis.nextAction;
        leadUpdate.reasons = analysis.reasons;
      }

      await analysis.save({ session });
      await Lead.updateOne({ _id: analysis.leadId }, { $set: leadUpdate }, { session }).exec();

      await Activity.create(
        [
          {
            leadId: analysis.leadId,
            actorId: input.reviewerId,
            actorEmail: input.reviewerEmail,
            type:
              input.action === 'deny'
                ? 'ai.approval_denied'
                : input.action === 'edit'
                  ? 'ai.approval_edited'
                  : 'ai.approval_granted',
            message:
              input.action === 'deny'
                ? `Human reviewer denied the AI verdict for this lead.${input.note ? ` Note: ${input.note}` : ''}`
                : input.action === 'edit'
                  ? `Human reviewer overrode the AI verdict to ${finalCategory}.${input.note ? ` Note: ${input.note}` : ''}`
                  : `Human reviewer approved the AI verdict (${finalCategory}).${input.note ? ` Note: ${input.note}` : ''}`,
            changes: {
              category: { from: analysis.category, to: finalCategory },
            },
            metadata: { analysisId: String(analysis._id) },
          },
        ],
        { session },
      );

      return { id: String(analysis._id) };
    });

    return {
      analysisId: result.id,
      outcome: input.action === 'deny' ? 'rejected' : 'completed',
      category: finalCategory,
      confidence: analysis.confidence,
      score: finalCategory ? categoryToScore(finalCategory) : analysis.score,
      summary: analysis.summary,
      nextAction: analysis.nextAction,
      reasons: analysis.reasons ?? [],
      requiresApproval: false,
      approvalReason: null,
      applied: input.action !== 'deny',
      guardrails: analysis.guardrails,
      policy: analysis.policy,
      dataQuality: analysis.dataQuality,
      signals: analysis.signals ?? {
        budget: null,
        authority: null,
        need: null,
        timeline: null,
        fit: null,
      },
      risks: analysis.risks ?? [],
      evidence: analysis.evidence ?? {
        fields: [],
        statedRatio: 0,
        enrichedRatio: 0,
        presentSignals: [],
        missingSignals: [],
      },
      latencyMs: analysis.latencyMs,
      error: null,
    };
  }

  /** Lists analyses awaiting human approval. */
  async listPendingApprovals(ownerId: string, limit = 50) {
    return AiAnalysis.find({ ownerId, status: 'pending_approval' })
      .sort({ createdAt: 1 })
      .limit(limit)
      .populate('leadId', 'name email company status')
      .lean()
      .exec();
  }

  /**
   * Reports how well the model has performed against this owner's human
   * decisions.
   *
   * Scoped to the owner for the same reason every other read is: one tenant
   * must never see another's calibration data.
   *
   * @param ownerId the owner whose decisions should be measured
   * @param since only consider decisions made at or after this date
   */
  async calibrationReport(ownerId: string, since?: Date): Promise<CalibrationReport> {
    const query: Record<string, unknown> = {
      ownerId,
      'humanOverride.action': { $exists: true },
    };
    if (since) {
      query.createdAt = { $gte: since };
    }

    const analyses = await AiAnalysis.find(query)
      .select('category confidence signals humanOverride')
      .lean()
      .exec();

    const decisions: HumanDecision[] = analyses.map((analysis) => ({
      modelCategory: (analysis.category as LeadCategory | null) ?? null,
      finalCategory: (analysis.humanOverride?.finalCategory as LeadCategory | null) ?? null,
      action: (analysis.humanOverride?.action as HumanDecision['action']) ?? 'denied',
      modelConfidence: typeof analysis.confidence === 'number' ? analysis.confidence : null,
      signals: (analysis.signals as HumanDecision['signals']) ?? null,
    }));

    return buildCalibrationReport(decisions);
  }
}
