/**
 * AI analysis history model.
 *
 * Every AI invocation — successful, rejected by a guardrail, or superseded by a
 * human override — is persisted here. This collection is the audit trail and
 * the grounding corpus for the RAG retriever.
 */
import mongoose, { Schema, type Model, type Types } from 'mongoose';
import { LEAD_CATEGORIES, type LeadCategory } from '../domain/enums.js';
import { getModel } from './model-registry.js';

export type AiAnalysisStatus = 'completed' | 'rejected' | 'pending_approval' | 'failed';
export type HumanOverrideAction = 'approved' | 'edited' | 'denied';

export interface AiAnalysisAttrs {
  leadId: Types.ObjectId;
  ownerId: Types.ObjectId;
  status: AiAnalysisStatus;
  provider: string;
  model: string;
  promptVersion: string;
  category: LeadCategory | null;
  confidence: number | null;
  score: number | null;
  summary: string | null;
  nextAction: string | null;
  reasons: string[];
  sources: string[];
  /**
   * Structured BANT-style evidence extracted by the model.
   *
   * The model already produces this - it is part of the output contract and
   * is validated before anything is persisted - but it was being dropped on
   * the way to the database. Keeping it means a rep can see *why* a lead was
   * called Hot ("budget: approved for Q3") rather than only free-text
   * reasons that cannot be queried or aggregated.
   */
  signals: {
    budget: string | null;
    authority: string | null;
    need: string | null;
    timeline: string | null;
    fit: string | null;
  };
  /** Caveats the model raised about the lead or the classification. */
  risks: string[];
  /**
   * Field-level provenance for the verdict.
   *
   * Names the specific fields the verdict rested on and how much weight each
   * one carried, so the score can be reconstructed and audited. A score with
   * no attribution cannot be explained to a rep who disputes it, and cannot
   * be recalibrated when the data it depended on goes stale.
   */
  evidence: {
    /** Fields that materially drove the verdict, with their contribution. */
    fields: Array<{
      field: string;
      /** `stated` = the lead told us; `enriched` = a third party told us. */
      origin: 'stated' | 'enriched' | 'absent';
      /** 0-1: how much this field contributed to the verdict. */
      weight: number;
      /** Human-readable note on what the field contributed. */
      detail: string;
    }>;
    /** How much of the verdict rested on the lead's own stated intent. */
    statedRatio: number;
    /** How much of the verdict rested on third-party enrichment. */
    enrichedRatio: number;
    /** Which BANT signals were actually found. */
    presentSignals: string[];
    /** Which BANT signals were absent. */
    missingSignals: string[];
  };
  /** Redacted snapshot of the exact input given to the model. */
  inputSnapshot: Record<string, unknown>;
  /** Raw provider response, truncated, kept for forensics. */
  rawOutput?: string | null;
  /** Guardrail evaluation result. */
  guardrails: {
    schemaValid: boolean;
    confidenceOk: boolean;
    injectionDetected: boolean;
    piiDetected: boolean;
    grounded: boolean;
    violations: string[];
  };
  /**
   * Ethical-use policy outcome.
   *
   * Persisted separately from `guardrails` because the policy answers a
   * different question: not "is this text safe to send to the model?" but
   * "should we be scoring this lead at all?". A `refuse` decision means no
   * verdict was produced and a human must handle the request.
   */
  policy: {
    decision: 'allow' | 'review' | 'refuse';
    reason: string | null;
    triggeredRules: string[];
  };
  /**
   * Data-quality assessment of the lead record at the time of analysis.
   *
   * Records how much of the score rested on stated intent versus third-party
   * enrichment, and which fields were missing. A score without this is a
   * confident number of unknown trustworthiness.
   */
  dataQuality: {
    coverage: number;
    missingFields: string[];
    insufficientData: boolean;
    grade: 'insufficient' | 'poor' | 'partial' | 'good' | 'complete';
    recommendation: 'enrich' | 'clarify' | 'human_review' | 'score';
    explanation: string;
    enrichmentDependence: 'none' | 'partial' | 'full';
    enrichmentDegraded: boolean;
  };
  /** True when the result was NOT auto-applied and requires human approval. */
  requiresApproval: boolean;
  approvalReason: string | null;
  humanOverride: {
    action: HumanOverrideAction | null;
    reviewerId: Types.ObjectId | null;
    reviewerEmail: string | null;
    finalCategory: LeadCategory | null;
    note: string | null;
    at: Date | null;
  };
  tokenUsage: {
    promptTokens: number | null;
    completionTokens: number | null;
    totalTokens: number | null;
  };
  latencyMs: number;
  error?: string | null;
}

export type AiAnalysisDocument = mongoose.Document & AiAnalysisAttrs;

const guardrailsSchema = new Schema(
  {
    schemaValid: { type: Boolean, default: false },
    confidenceOk: { type: Boolean, default: false },
    injectionDetected: { type: Boolean, default: false },
    piiDetected: { type: Boolean, default: false },
    grounded: { type: Boolean, default: false },
    violations: { type: [String], default: [] },
  },
  { _id: false },
);

const policySchema = new Schema(
  {
    decision: { type: String, enum: ['allow', 'review', 'refuse'], default: 'allow' },
    reason: { type: String, default: null },
    triggeredRules: { type: [String], default: [] },
  },
  { _id: false },
);

const dataQualitySchema = new Schema(
  {
    coverage: { type: Number, default: 0 },
    missingFields: { type: [String], default: [] },
    insufficientData: { type: Boolean, default: false },
    grade: {
      type: String,
      enum: ['insufficient', 'poor', 'partial', 'good', 'complete'],
      default: 'insufficient',
    },
    recommendation: {
      type: String,
      enum: ['enrich', 'clarify', 'human_review', 'score'],
      default: 'enrich',
    },
    explanation: { type: String, default: '' },
    enrichmentDependence: { type: String, enum: ['none', 'partial', 'full'], default: 'none' },
    enrichmentDegraded: { type: Boolean, default: false },
  },
  { _id: false },
);

const humanOverrideSchema = new Schema(
  {
    action: { type: String, enum: ['approved', 'edited', 'denied'], default: null },
    reviewerId: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    reviewerEmail: { type: String, default: null },
    finalCategory: { type: String, enum: [...LEAD_CATEGORIES, null], default: null },
    note: { type: String, default: null },
    at: { type: Date, default: null },
  },
  { _id: false },
);

const aiAnalysisSchema = new Schema<AiAnalysisAttrs, Model<AiAnalysisAttrs>>(
  {
    leadId: { type: Schema.Types.ObjectId, ref: 'Lead', required: true, index: true },
    ownerId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    status: {
      type: String,
      enum: ['completed', 'rejected', 'pending_approval', 'failed'],
      required: true,
      index: true,
    },
    provider: { type: String, required: true },
    model: { type: String, required: true },
    promptVersion: { type: String, required: true, index: true },
    category: { type: String, enum: [...LEAD_CATEGORIES, null], default: null },
    confidence: { type: Number, min: 0, max: 1, default: null },
    score: { type: Number, min: 0, max: 1, default: null },
    summary: { type: String, default: null, maxlength: 2000 },
    nextAction: { type: String, default: null, maxlength: 1000 },
    reasons: { type: [String], default: [] },
    sources: { type: [String], default: [] },
    signals: {
      type: {
        budget: { type: String, default: null },
        authority: { type: String, default: null },
        need: { type: String, default: null },
        timeline: { type: String, default: null },
        fit: { type: String, default: null },
      },
      default: () => ({
        budget: null,
        authority: null,
        need: null,
        timeline: null,
        fit: null,
      }),
    },
    risks: { type: [String], default: [] },
    evidence: {
      type: {
        fields: {
          type: [
            new Schema(
              {
                field: { type: String, required: true },
                origin: {
                  type: String,
                  enum: ['stated', 'enriched', 'absent'],
                  required: true,
                },
                weight: { type: Number, min: 0, max: 1, default: 0 },
                detail: { type: String, default: '' },
              },
              { _id: false },
            ),
          ],
          default: [],
        },
        statedRatio: { type: Number, min: 0, max: 1, default: 0 },
        enrichedRatio: { type: Number, min: 0, max: 1, default: 0 },
        presentSignals: { type: [String], default: [] },
        missingSignals: { type: [String], default: [] },
      },
      default: () => ({
        fields: [],
        statedRatio: 0,
        enrichedRatio: 0,
        presentSignals: [],
        missingSignals: [],
      }),
    },
    inputSnapshot: { type: Schema.Types.Mixed, default: {} },
    rawOutput: { type: String, default: null, maxlength: 20000 },
    guardrails: { type: guardrailsSchema, default: () => ({}) },
    policy: { type: policySchema, default: () => ({}) },
    dataQuality: { type: dataQualitySchema, default: () => ({}) },
    requiresApproval: { type: Boolean, default: false, index: true },
    approvalReason: { type: String, default: null },
    humanOverride: { type: humanOverrideSchema, default: () => ({}) },
    tokenUsage: {
      promptTokens: { type: Number, default: null },
      completionTokens: { type: Number, default: null },
      totalTokens: { type: Number, default: null },
    },
    latencyMs: { type: Number, default: 0 },
    error: { type: String, default: null },
  },
  { timestamps: true },
);

// Latest analysis for a lead (used by the "most recent verdict" lookup).
aiAnalysisSchema.index({ leadId: 1, createdAt: -1 });
// Approval queue: pending items for a reviewer.
aiAnalysisSchema.index({ status: 1, requiresApproval: 1, createdAt: -1 });
// RAG grounding corpus: recent completed, human-approved outcomes.
aiAnalysisSchema.index({ status: 1, category: 1, createdAt: -1 });

export const AiAnalysis = getModel<AiAnalysisAttrs, Model<AiAnalysisAttrs>>(
  'AiAnalysis',
  aiAnalysisSchema,
  () => mongoose.model<AiAnalysisAttrs>('AiAnalysis', aiAnalysisSchema),
);
