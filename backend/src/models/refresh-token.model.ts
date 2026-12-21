/**
 * Refresh-token model.
 *
 * Refresh tokens are stored as SHA-256 hashes so a database leak does not hand
 * an attacker usable credentials. Each token is bound to a device/session and
 * can be revoked individually, which is what enables "sign out this device" and
 * token-reuse detection.
 */
import mongoose, { Schema, type Model, type Types } from 'mongoose';
import { getModel } from './model-registry.js';

export interface RefreshTokenAttrs {
  userId: Types.ObjectId;
  tokenHash: string;
  expiresAt: Date;
  revokedAt: Date | null;
  /** Rotated-to token hash, for reuse detection. */
  replacedBy: string | null;
  userAgent: string | null;
  ip: string | null;
}

export type RefreshTokenDocument = mongoose.Document & RefreshTokenAttrs;

const refreshTokenSchema = new Schema<RefreshTokenAttrs, Model<RefreshTokenAttrs>>(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    tokenHash: { type: String, required: true, unique: true, index: true },
    expiresAt: { type: Date, required: true },
    revokedAt: { type: Date, default: null },
    replacedBy: { type: String, default: null },
    userAgent: { type: String, default: null, maxlength: 512 },
    ip: { type: String, default: null },
  },
  { timestamps: true },
);

// TTL index: Mongo removes expired documents automatically.
refreshTokenSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const RefreshToken = getModel<RefreshTokenAttrs, Model<RefreshTokenAttrs>>(
  'RefreshToken',
  refreshTokenSchema,
  () => mongoose.model<RefreshTokenAttrs>('RefreshToken', refreshTokenSchema),
);
