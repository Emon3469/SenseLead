/**
 * Knowledge document model — the RAG corpus.
 *
 * Seeded from the markdown files in `src/knowledge` on boot. Each document is
 * chunked into overlapping passages so that a retrieval hit returns enough
 * surrounding context to ground an answer without exceeding the prompt budget.
 */
import mongoose, { Schema, type Model } from 'mongoose';
import { getModel } from './model-registry.js';

export interface KnowledgeChunk {
  chunkIndex: number;
  text: string;
  /** Word count of the chunk, used to enforce a prompt token budget. */
  tokens: number;
}

export interface KnowledgeDocAttrs {
  docId: string;
  title: string;
  category: string;
  tags: string[];
  source: string;
  content: string;
  chunks: KnowledgeChunk[];
  version: string;
}

export type KnowledgeDocDocument = mongoose.Document & KnowledgeDocAttrs;

const knowledgeChunkSchema = new Schema<KnowledgeChunk>(
  {
    chunkIndex: { type: Number, required: true },
    text: { type: String, required: true },
    tokens: { type: Number, required: true },
  },
  { _id: false },
);

const knowledgeDocSchema = new Schema<KnowledgeDocAttrs, Model<KnowledgeDocAttrs>>(
  {
    docId: { type: String, required: true, unique: true, index: true },
    title: { type: String, required: true },
    category: { type: String, required: true, index: true },
    tags: { type: [String], default: [], index: true },
    source: { type: String, required: true },
    content: { type: String, required: true },
    chunks: { type: [knowledgeChunkSchema], default: [] },
    version: { type: String, default: '1' },
  },
  { timestamps: true },
);

export const KnowledgeDoc = getModel<KnowledgeDocAttrs, Model<KnowledgeDocAttrs>>(
  'KnowledgeDoc',
  knowledgeDocSchema,
  () => mongoose.model<KnowledgeDocAttrs>('KnowledgeDoc', knowledgeDocSchema),
);
