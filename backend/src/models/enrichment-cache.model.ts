/**
 * Enrichment cache model.
 *
 * Keyed by the normalized email (or bare domain) so repeated enrichment of the
 * same lead never costs a third-party API call. Entries carry a TTL and are
 * refreshed lazily; expired rows are also swept by a periodic job.
 */
import mongoose, { Schema, type Model } from 'mongoose';
import type { EnrichmentData } from './lead.model.js';
import { getModel } from './model-registry.js';

export interface EnrichmentCacheAttrs {
  key: string;
  kind: 'email' | 'domain';
  data: EnrichmentData | null;
  status: 'hit' | 'miss';
  hits: number;
  expiresAt: Date;
}

export type EnrichmentCacheDocument = mongoose.Document & EnrichmentCacheAttrs;

const enrichmentCacheSchema = new Schema<EnrichmentCacheAttrs, Model<EnrichmentCacheAttrs>>(
  {
    key: { type: String, required: true, unique: true, index: true },
    kind: { type: String, enum: ['email', 'domain'], required: true },
    data: { type: Schema.Types.Mixed, default: null },
    status: { type: String, enum: ['hit', 'miss'], default: 'miss' },
    hits: { type: Number, default: 0 },
    expiresAt: { type: Date, required: true, index: { expireAfterSeconds: 0 } },
  },
  { timestamps: true },
);

export const EnrichmentCache = getModel<EnrichmentCacheAttrs, Model<EnrichmentCacheAttrs>>(
  'EnrichmentCache',
  enrichmentCacheSchema,
  () => mongoose.model<EnrichmentCacheAttrs>('EnrichmentCache', enrichmentCacheSchema),
);
