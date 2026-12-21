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
    inputSnapshot: { type: Schema.Types.Mixed, default: {} },
    rawOutput: { type: String, default: null, maxlength: 20000 },
    guardrails: { type: guardrailsSchema, default: () => ({}) },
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
