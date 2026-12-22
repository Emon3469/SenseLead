/**
 * Lead model — the core business entity.
 *
 * The current AI verdict is denormalised onto the lead for fast list queries
 * (badge + confidence in a single read), while the full history lives in the
 * separate `ai_analyses` collection for auditability and RAG grounding.
 */
import mongoose, { Schema, type Model, type Types } from 'mongoose';
import {
  LEAD_CATEGORIES,
  LEAD_STATUSES,
  ENRICHMENT_STATUSES,
  type LeadCategory,
  type LeadStatus,
  type EnrichmentStatus,
} from '../domain/enums.js';
import { getModel } from './model-registry.js';
import {
  assessEnrichmentFreshness,
  assessScoreFreshness,
} from '../services/lead/freshness.service.js';

export interface EnrichmentData {
  source: string;
  status: EnrichmentStatus;
  fetchedAt?: Date | null;
  domain?: string;
  companyName?: string;
  companySize?: string;
  industry?: string;
  location?: string;
  description?: string;
  technologies?: string[];
  linkedinUrl?: string;
  seniority?: string;
  emailDeliverable?: boolean;
  emailType?: string;
  score?: number;
  raw?: Record<string, unknown>;
  error?: string;
}

export interface LeadAttrs {
  ownerId: Types.ObjectId;
  name: string;
  email: string;
  phone?: string | null;
  company?: string | null;
  message?: string | null;
  title?: string | null;
  status: LeadStatus;
  category: LeadCategory | null;
  confidence: number | null;
  score: number | null;
  summary: string | null;
  nextAction: string | null;
  reasons: string[];
  sources: string[];
  enrichment: EnrichmentData | null;
  assignedTo: Types.ObjectId | null;
  tags: string[];
  isDeleted: boolean;
  deletedAt: Date | null;
  lastAnalyzedAt: Date | null;
  aiModel: string | null;
  aiProvider: string | null;
  promptVersion: string | null;
}

export interface LeadModelType extends Model<LeadAttrs> {
  /** Text search across the fields a salesperson would actually search by. */
  staticIndexes: true;
}

export type LeadDocument = mongoose.Document & LeadAttrs;

const enrichmentSchema = new Schema<EnrichmentData>(
  {
    source: { type: String, required: true },
    status: {
      type: String,
      enum: ENRICHMENT_STATUSES,
      required: true,
    },
    fetchedAt: { type: Date, default: null },
    domain: { type: String },
    companyName: { type: String },
    companySize: { type: String },
    industry: { type: String },
    location: { type: String },
    description: { type: String },
    technologies: { type: [String], default: [] },
    linkedinUrl: { type: String },
    seniority: { type: String },
    emailDeliverable: { type: Boolean },
    emailType: { type: String },
    score: { type: Number },
    raw: { type: Schema.Types.Mixed },
    error: { type: String },
  },
  { _id: false },
);

const leadSchema = new Schema<LeadAttrs, LeadModelType>(
  {
    ownerId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    name: {
      type: String,
      required: [true, 'Lead name is required'],
      trim: true,
      maxlength: 160,
    },
    email: {
      type: String,
      required: [true, 'Lead email is required'],
      lowercase: true,
      trim: true,
      maxlength: 254,
    },
    phone: {
      type: String,
      trim: true,
      maxlength: 40,
      default: null,
    },
    company: {
      type: String,
      trim: true,
      maxlength: 160,
      default: null,
    },
    title: {
      type: String,
      trim: true,
      maxlength: 160,
      default: null,
    },
    message: {
      type: String,
      trim: true,
      maxlength: 5000,
      default: null,
    },
    status: {
      type: String,
      enum: LEAD_STATUSES,
      default: 'New',
      required: true,
    },
    category: {
      type: String,
      enum: [...LEAD_CATEGORIES, null],
      default: null,
    },
    confidence: {
      type: Number,
      min: 0,
      max: 1,
      default: null,
    },
    score: {
      type: Number,
      min: 0,
      max: 1,
      default: null,
    },
    summary: { type: String, default: null, maxlength: 2000 },
    nextAction: { type: String, default: null, maxlength: 1000 },
    reasons: { type: [String], default: [] },
    sources: { type: [String], default: [] },
    enrichment: { type: enrichmentSchema, default: null },
    assignedTo: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      default: null,
      index: true,
    },
    tags: { type: [String], default: [] },
    isDeleted: { type: Boolean, default: false, index: true },
    deletedAt: { type: Date, default: null },
    lastAnalyzedAt: { type: Date, default: null },
    aiModel: { type: String, default: null },
    aiProvider: { type: String, default: null },
    promptVersion: { type: String, default: null },
  },
  {
    timestamps: true,
    toJSON: {
      virtuals: true,
      transform(_doc, ret: Record<string, unknown>) {
        ret.id = String(ret._id);
        delete ret._id;
        delete ret.__v;
        // Surface score freshness on every lead response. A score that is
        // quietly months old looks exactly like a score that is minutes old,
        // and reps act on it either way.
        ret.scoreFreshness = assessScoreFreshness(
          ret.lastAnalyzedAt as Date | null,
          ret.category as LeadCategory | null,
        );
        ret.enrichmentFreshness = assessEnrichmentFreshness(
          ret.enrichment as { source?: string | null; fetchedAt?: Date | null } | null,
        );
        return ret;
      },
    },
  },
);

// ── Indexes ────────────────────────────────────────────────────────────────
// Ownership-scoped list query (the single most frequent access pattern).
leadSchema.index({ ownerId: 1, isDeleted: 1, status: 1, createdAt: -1 });
// Filter by category within an owner's pipeline.'
leadSchema.index({ ownerId: 1, isDeleted: 1, category: 1, createdAt: -1 });
// Duplicate-lead detection: same email per owner among live leads.
// `partialFilterExpression` keeps soft-deleted rows out of the uniqueness set.
leadSchema.index(
  { ownerId: 1, email: 1 },
  {
    unique: true,
    partialFilterExpression: { isDeleted: false },
    name: 'owner_email_unique_live',
  },
);
// Free-text search across the fields a rep would search by.
leadSchema.index({ name: 'text', company: 'text', message: 'text', email: 'text' });
// Assignment / triage queues.
leadSchema.index({ assignedTo: 1, isDeleted: 1 });
leadSchema.index({ createdAt: -1 });

export const Lead = getModel<LeadAttrs, LeadModelType>(
  'Lead',
  leadSchema,
  () => mongoose.model<LeadAttrs, LeadModelType>('Lead', leadSchema),
);
