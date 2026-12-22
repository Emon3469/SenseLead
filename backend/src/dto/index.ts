/**
 * Request/response DTOs with Zod schemas.
 *
 * Keeping every shape in one place means the API contract is reviewable at a
 * glance and the validation rules cannot drift between the route definitions
 * and the handlers.
 */
import { z } from 'zod';
import { LEAD_CATEGORIES, LEAD_STATUSES, USER_ROLES } from '../domain/enums.js';
import { paginationSchema } from '../utils/pagination.js';

// ── Auth ──────────────────────────────────────────────────────────────────

export const registerSchema = z.object({
  email: z.string().email('A valid email address is required').max(254),
  password: z
    .string()
    .min(10, 'Password must be at least 10 characters')
    .max(128, 'Password must be at most 128 characters')
    .regex(/[a-z]/, 'Password must contain a lowercase letter')
    .regex(/[A-Z]/, 'Password must contain an uppercase letter')
    .regex(/\d/, 'Password must contain a digit'),
  name: z.string().min(2, 'Name must be at least 2 characters').max(120),
});

export const loginSchema = z.object({
  email: z.string().email('A valid email address is required').max(254),
  password: z.string().min(1, 'Password is required').max(128),
});

export const refreshSchema = z.object({
  refreshToken: z.string().min(10, 'refreshToken is required').max(512),
});

// ── Leads ─────────────────────────────────────────────────────────────────

/**
 * An optional string field.
 *
 * An empty string is treated as "not supplied" rather than as a validation
 * failure: a client sending `company: ""` means "there is no company", and
 * rejecting it with a 422 would be a surprising API.
 *
 * The emptiness check happens on the trimmed value *before* the min-length
 * rule, so `''` becomes `null` and passes.
 */
const optionalNullableString = (max: number) =>
  z
    .string()
    .trim()
    .transform((value) => (value === '' ? null : value))
    .nullable()
    .optional()
    .refine(
      (value) => value === null || value === undefined || (value.length >= 1 && value.length <= max),
      { message: `Must be at most ${max} characters` },
    );

export const createLeadSchema = z.object({
  name: z.string().trim().min(2, 'Name must be at least 2 characters').max(160),
  email: z.string().email('A valid email address is required').max(254),
  phone: optionalNullableString(40),
  company: optionalNullableString(160),
  title: optionalNullableString(160),
  message: optionalNullableString(5000),
  status: z.enum(LEAD_STATUSES).optional(),
  tags: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
  assignedTo: z.string().regex(/^[a-f\d]{24}$/i, 'assignedTo must be a valid id').nullable().optional(),
});

export const updateLeadSchema = z
  .object({
    name: z.string().trim().min(2).max(160).optional(),
    email: z.string().email().max(254).optional(),
    phone: optionalNullableString(40),
    company: optionalNullableString(160),
    title: optionalNullableString(160),
    message: optionalNullableString(5000),
    tags: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
    assignedTo: z.string().regex(/^[a-f\d]{24}$/i).nullable().optional(),
    category: z.enum(LEAD_CATEGORIES).nullable().optional(),
    summary: z.string().trim().max(2000).nullable().optional(),
    nextAction: z.string().trim().max(1000).nullable().optional(),
  })
  .refine((data) => Object.keys(data).length > 0, {
    message: 'At least one field must be provided',
  });

export const leadIdParamSchema = z.object({
  id: z.string().regex(/^[a-f\d]{24}$/i, 'Invalid lead id'),
});

export const listLeadsQuerySchema = paginationSchema.extend({
  status: z.enum(LEAD_STATUSES).optional(),
  category: z.enum(LEAD_CATEGORIES).optional(),
  search: z.string().trim().max(120).optional(),
  tag: z.string().trim().max(40).optional(),
  assignedTo: z.string().regex(/^[a-f\d]{24}$/i).optional(),
  minConfidence: z.coerce.number().min(0).max(1).optional(),
  createdFrom: z.coerce.date().optional(),
  createdTo: z.coerce.date().optional(),
  sortBy: z.enum(['createdAt', 'updatedAt', 'name', 'company', 'confidence', 'score']).optional(),
  sortOrder: z.enum(['asc', 'desc']).optional(),
});

// ── Status transition ─────────────────────────────────────────────────────

export const updateStatusSchema = z.object({
  status: z.enum(LEAD_STATUSES),
  reason: z.string().trim().max(500).optional(),
});

// ── AI ────────────────────────────────────────────────────────────────────

export const analyzeLeadSchema = z.object({
  skipEnrichment: z.boolean().default(false),
  force: z.boolean().default(false),
});

export const approvalSchema = z
  .object({
    action: z.enum(['approve', 'edit', 'deny']),
    finalCategory: z.enum(LEAD_CATEGORIES).optional(),
    note: z.string().trim().max(500).optional(),
  })
  .refine((data) => data.action !== 'edit' || data.finalCategory !== undefined, {
    // An edit that does not change the category is indistinguishable from an
    // approval, so the caller must state the category explicitly.
    message: 'finalCategory is required when the action is "edit"',
    path: ['finalCategory'],
  });

export const listAnalysesQuerySchema = paginationSchema.extend({
  status: z.enum(['completed', 'rejected', 'pending_approval', 'failed']).optional(),
  leadId: z.string().regex(/^[a-f\d]{24}$/i).optional(),
});

export const analysisIdParamSchema = z.object({
  analysisId: z.string().regex(/^[a-f\d]{24}$/i, 'Invalid analysis id'),
});

// ── Admin / users ─────────────────────────────────────────────────────────

export const updateUserRoleSchema = z.object({
  role: z.enum(USER_ROLES),
});

export type RegisterDto = z.infer<typeof registerSchema>;
export type LoginDto = z.infer<typeof loginSchema>;
export type CreateLeadDto = z.infer<typeof createLeadSchema>;
export type UpdateLeadDto = z.infer<typeof updateLeadSchema>;
export type ListLeadsQueryDto = z.infer<typeof listLeadsQuerySchema>;
export type ApprovalDto = z.infer<typeof approvalSchema>;
export type AnalyzeLeadDto = z.infer<typeof analyzeLeadSchema>;
export type AnalysisQueryDto = z.infer<typeof listAnalysesQuerySchema>;
