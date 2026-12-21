/**
 * Activity / audit log model.
 *
 * Append-only. Records every meaningful state change with a diff of the fields
 * that changed, so a reviewer can reconstruct what happened and who did it.
 */
import mongoose, { Schema, type Model, type Types } from 'mongoose';
import { ACTIVITY_TYPES, type ActivityType } from '../domain/enums.js';
import { getModel } from './model-registry.js';

export interface ActivityAttrs {
  leadId: Types.ObjectId | null;
  actorId: Types.ObjectId | null;
  actorEmail: string | null;
  type: ActivityType;
  message: string;
  /** Only the fields that changed — keeps the log readable and small. */
  changes?: Record<string, { from: unknown; to: unknown }> | null;
  metadata?: Record<string, unknown> | null;
  ip?: string | null;
  userAgent?: string | null;
}

export type ActivityDocument = mongoose.Document & ActivityAttrs;

const activitySchema = new Schema<ActivityAttrs, Model<ActivityAttrs>>(
  {
    leadId: { type: Schema.Types.ObjectId, ref: 'Lead', default: null, index: true },
    actorId: { type: Schema.Types.ObjectId, ref: 'User', default: null, index: true },
    actorEmail: { type: String, default: null },
    type: { type: String, enum: ACTIVITY_TYPES, required: true, index: true },
    message: { type: String, required: true, maxlength: 1000 },
    changes: { type: Schema.Types.Mixed, default: null },
    metadata: { type: Schema.Types.Mixed, default: null },
    ip: { type: String, default: null },
    userAgent: { type: String, default: null, maxlength: 512 },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);

// Timeline view for a single lead, newest first.
activitySchema.index({ leadId: 1, createdAt: -1 });
// Global audit feed.
activitySchema.index({ createdAt: -1 });
activitySchema.index({ type: 1, createdAt: -1 });

export const Activity = getModel<ActivityAttrs, Model<ActivityAttrs>>(
  'Activity',
  activitySchema,
  () => mongoose.model<ActivityAttrs>('Activity', activitySchema),
);
