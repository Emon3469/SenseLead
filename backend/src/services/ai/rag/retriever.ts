/**
 * RAG retriever.
 *
 * The corpus is deliberately small and deterministic: an ICP (ideal customer
 * profile) knowledge base plus historical outcomes from closed leads.
 *
 * Retrieval uses BM25-style lexical scoring over tokenised chunks. This is a
 * conscious engineering choice:
 *  - It requires no vector database or embedding API, so the demo runs offline
 *    and costs nothing.
 *  - It is fully explainable: every retrieved chunk carries the terms that
 *    matched, which is exactly what an interviewer asks about ("why did the
 *    model say this?").
 *
 * The `VectorStore` interface below makes it possible to swap in an embedding
 * based retriever later without touching the pipeline.
 */
import { KnowledgeDoc } from '../../../models/knowledge-doc.model.js';
import { AiAnalysis } from '../../../models/ai-analysis.model.js';
import { config } from '../../../config/index.js';
import { escapeRegExp } from '../../../utils/helpers.js';

export interface RetrievedChunk {
  id: string;
  text: string;
  title: string;
  source: string;
  category: string;
  score: number;
  /** Terms that caused the match — surfaced to the user for explainability. */
  matchedTerms: string[];
}

export interface VectorStore {
  search(query: string, topK: number): Promise<RetrievedChunk[]>;
}

const STOP_WORDS = new Set([
  'the', 'a', 'an', 'and', 'or', 'but', 'if', 'then', 'else', 'of', 'to', 'in', 'on', 'at',
  'for', 'with', 'by', 'from', 'as', 'is', 'are', 'was', 'were', 'be', 'been', 'being', 'it',
  'this', 'that', 'these', 'those', 'we', 'you', 'they', 'he', 'she', 'i', 'our', 'your',
  'their', 'my', 'me', 'us', 'them', 'has', 'have', 'had', 'do', 'does', 'did', 'will',
  'would', 'should', 'could', 'can', 'not', 'no', 'yes', 'about', 'into', 'over', 'under',
  'lead', 'leads', 'company', 'email', 'message',
]);

export function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s.@+-]/g, ' ')
    .split(/\s+/)
    .map((token) => token.trim())
    .filter((token) => token.length > 1 && !STOP_WORDS.has(token));
}

/**
 * BM25 scoring over a candidate chunk set.
 * k1 controls term-frequency saturation; b controls length normalisation.
 */
export function bm25Score(
  queryTerms: string[],
  chunkText: string,
  averageLength: number,
  documentFrequencies: Map<string, number>,
  totalDocuments: number,
): { score: number; matchedTerms: string[] } {
  const tokens = tokenize(chunkText);
  if (tokens.length === 0) return { score: 0, matchedTerms: [] };

  const termFrequency = new Map<string, number>();
  for (const token of tokens) {
    termFrequency.set(token, (termFrequency.get(token) ?? 0) + 1);
  }

  const k1 = 1.5;
  const b = 0.75;
  let score = 0;
  const matchedTerms: string[] = [];

  for (const term of queryTerms) {
    const tf = termFrequency.get(term);
    if (!tf) continue;
    matchedTerms.push(term);

    const df = documentFrequencies.get(term) ?? 0;
    const idf = Math.log(1 + (totalDocuments - df + 0.5) / (df + 0.5));
    const norm = tf * (k1 + 1);
    const denominator = tf + k1 * (1 - b + b * (tokens.length / Math.max(1, averageLength)));
    score += idf * (norm / denominator);
  }

  return { score, matchedTerms };
}

/** Token-overlap similarity used for scoring historical outcome chunks. */
export function overlapScore(queryTerms: string[], text: string): { score: number; matchedTerms: string[] } {
  const tokens = new Set(tokenize(text));
  if (tokens.size === 0 || queryTerms.length === 0) return { score: 0, matchedTerms: [] };

  let hits = 0;
  const matchedTerms: string[] = [];
  for (const term of queryTerms) {
    if (tokens.has(term)) {
      hits += 1;
      matchedTerms.push(term);
    }
  }
  return { score: hits / queryTerms.length, matchedTerms };
}

export class MongoKnowledgeRetriever implements VectorStore {
  /**
   * Retrieves the most relevant knowledge-base chunks and historical outcomes.
   */
  async search(query: string, topK: number = config.ai.ragTopK): Promise<RetrievedChunk[]> {
    const queryTerms = tokenize(query);
    if (queryTerms.length === 0) return [];

    const [docs, history] = await Promise.all([
      KnowledgeDoc.find().select('docId title category source chunks content').lean(),
      AiAnalysis.find({ status: 'completed', requiresApproval: false })
        .sort({ createdAt: -1 })
        .limit(200)
        .select('category confidence summary reasons inputSnapshot createdAt')
        .lean(),
    ]);

    interface Candidate {
      id: string;
      text: string;
      title: string;
      source: string;
      category: string;
      score: number;
      matchedTerms: string[];
    }

    const candidates: Candidate[] = [];

    // ── Knowledge-base passages ────────────────────────────────────────────
    const allChunks = docs.flatMap((doc) =>
      (doc.chunks ?? []).map((chunk) => ({
        id: `${doc.docId}#${chunk.chunkIndex}`,
        text: chunk.text,
        title: doc.title,
        source: doc.source,
        category: doc.category,
      })),
    );

    const documentFrequencies = new Map<string, number>();
    for (const term of new Set(queryTerms)) {
      let count = 0;
      for (const chunk of allChunks) {
        if (tokenize(chunk.text).includes(term)) count += 1;
      }
      documentFrequencies.set(term, count);
    }

    const averageLength =
      allChunks.reduce((sum, chunk) => sum + tokenize(chunk.text).length, 0) /
      Math.max(1, allChunks.length);

    for (const chunk of allChunks) {
      const { score, matchedTerms } = bm25Score(
        queryTerms,
        chunk.text,
        averageLength,
        documentFrequencies,
        allChunks.length,
      );
      if (score > 0) {
        candidates.push({ ...chunk, score, matchedTerms });
      }
    }

    // ── Historical outcomes (grounding on what actually happened) ─────────
    for (const item of history) {
      const text = [
        item.summary ?? '',
        ...(item.reasons ?? []),
        JSON.stringify(item.inputSnapshot ?? {}),
      ]
        .join(' ')
        .slice(0, 1200);

      const { score, matchedTerms } = overlapScore(queryTerms, text);
      if (score > 0.05) {
        candidates.push({
          id: `history:${String(item._id)}`,
          text,
          title: `Historical outcome (${item.category ?? 'unknown'})`,
          source: 'historical_leads',
          category: 'history',
          score: score * 1.2,
          matchedTerms,
        });
      }
    }

    return candidates
      .sort((a, b) => b.score - a.score)
      .slice(0, topK)
      .map((chunk) => ({
        id: chunk.id,
        text: chunk.text,
        title: chunk.title,
        source: chunk.source,
        category: chunk.category,
        score: Number(chunk.score.toFixed(4)),
        matchedTerms: chunk.matchedTerms.slice(0, 8),
      }));
  }
}

/**
 * A deterministic retriever used by tests and offline demos.
 * Returns a fixed set of chunks regardless of the query.
 */
export class StaticRetriever implements VectorStore {
  constructor(private readonly chunks: RetrievedChunk[] = []) {}

  async search(_query: string, topK: number = config.ai.ragTopK): Promise<RetrievedChunk[]> {
    return this.chunks.slice(0, topK);
  }
}

/**
 * Extracts citation strings from retrieved chunks for the audit trail.
 */
export function toCitations(chunks: RetrievedChunk[]): string[] {
  return chunks.map((chunk) => `${chunk.title} [${chunk.source}]`);
}

/**
 * Builds a compact context block for the prompt, bounded by a character budget.
 */
export function formatContext(chunks: RetrievedChunk[], maxChars = 4000): string {
  if (chunks.length === 0) return '(no context available)';
  const parts: string[] = [];
  let used = 0;
  for (const chunk of chunks) {
    const block = `[${chunk.source}] ${chunk.text}`;
    if (used + block.length > maxChars) break;
    parts.push(block);
    used += block.length;
  }
  return parts.join('\n---\n') || '(no context available)';
}

export { escapeRegExp };
