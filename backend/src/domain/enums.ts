/**
 * Canonical domain enums.
 *
 * These are the single source of truth for the business vocabulary. They are
 * shared by the Mongoose schemas, the Zod validation layer and the AI pipeline
 * so that a value can never be accepted in one layer and rejected in another.
 */

export const LEAD_STATUSES = ['New', 'Contacted', 'Qualified', 'Closed'] as const;
export type LeadStatus = (typeof LEAD_STATUSES)[number];

export const LEAD_CATEGORIES = ['Hot', 'Warm', 'Cold'] as const;
export type LeadCategory = (typeof LEAD_CATEGORIES)[number];

/** Numeric score used for ranking/comparison independent of the label. */
export const CATEGORY_SCORES: Record<LeadCategory, number> = {
  Hot: 1,
  Warm: 0.5,
  Cold: 0,
};

export const USER_ROLES = ['Admin', 'Agent'] as const;
export type UserRole = (typeof USER_ROLES)[number];

export const ENRICHMENT_STATUSES = ['pending', 'success', 'failed', 'skipped'] as const;
export type EnrichmentStatus = (typeof ENRICHMENT_STATUSES)[number];

export const ACTIVITY_TYPES = [
  'lead.created',
  'lead.updated',
  'lead.deleted',
  'lead.restored',
  'lead.status_changed',
  'lead.enriched',
  'lead.enrichment_failed',
  'ai.analysis_started',
  'ai.analysis_completed',
  'ai.analysis_rejected',
  'ai.approval_requested',
  'ai.approval_granted',
  'ai.approval_denied',
  'ai.approval_edited',
  'user.registered',
  'user.logged_in',
] as const;
export type ActivityType = (typeof ACTIVITY_TYPES)[number];

/**
 * Legal status transitions.
 *
 * A lead may move forward along the pipeline, stay put, or be reopened from
 * Closed. Moving backwards past `Contacted` requires an explicit reason and is
 * surfaced as a distinct, auditable event.
 */
export const STATUS_TRANSITIONS: Record<LeadStatus, readonly LeadStatus[]> = {
  New: ['Contacted', 'Qualified', 'Closed'],
  Contacted: ['Qualified', 'Closed', 'New'],
  Qualified: ['Closed', 'Contacted'],
  Closed: ['New'],
};

export function isValidStatusTransition(from: LeadStatus, to: LeadStatus): boolean {
  return STATUS_TRANSITIONS[from]?.includes(to) ?? false;
}

/** Score used when the AI pipeline produces no usable numeric score. */
export const NEUTRAL_SCORE = 0.5;
