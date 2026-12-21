/**
 * Knowledge base service.
 *
 * Loads the markdown documents that describe our Ideal Customer Profile (ICP)
 * from `src/knowledge`, chunks them and stores them in MongoDB. The RAG
 * retriever queries this collection.
 *
 * Chunking uses overlapping windows so a retrieval hit carries enough of the
 * surrounding passage to be useful out of context.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { knowledgeBaseDir } from '../../config/index.js';
import { childLogger } from '../../config/logger.js';
import { KnowledgeDoc } from '../../models/knowledge-doc.model.js';

const log = childLogger('knowledge');

const CHUNK_SIZE_WORDS = 110;
const CHUNK_OVERLAP_WORDS = 25;

export interface Chunk {
  chunkIndex: number;
  text: string;
  tokens: number;
}

/**
 * Splits text into overlapping word windows.
 * Exported so it can be unit-tested independently of the filesystem.
 */
export function chunkText(text: string, size = CHUNK_SIZE_WORDS, overlap = CHUNK_OVERLAP_WORDS): Chunk[] {
  const words = text.replace(/\r\n/g, '\n').split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];

  const chunks: Chunk[] = [];
  const stride = Math.max(1, size - overlap);
  let index = 0;

  for (let start = 0; start < words.length; start += stride) {
    const slice = words.slice(start, start + size);
    if (slice.length === 0) break;
    chunks.push({
      chunkIndex: index++,
      text: slice.join(' '),
      tokens: slice.length,
    });
    if (start + size >= words.length) break;
  }

  return chunks;
}

interface ParsedDoc {
  docId: string;
  title: string;
  category: string;
  tags: string[];
  content: string;
}

/**
 * Parses the front-matter of a knowledge markdown file.
 * Format:
 *   ---
 *   title: ...
 *   category: ...
 *   tags: a, b, c
 *   ---
 */
export function parseKnowledgeDoc(fileName: string, raw: string): ParsedDoc {
  const frontMatterMatch = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(raw);

  let title = fileName.replace(/\.md$/i, '').replace(/[-_]/g, ' ');
  let category = 'general';
  let tags: string[] = [];
  let content = raw;

  if (frontMatterMatch) {
    const frontMatter = frontMatterMatch[1] ?? '';
    content = frontMatterMatch[2] ?? '';
    for (const line of frontMatter.split(/\r?\n/)) {
      const separator = line.indexOf(':');
      if (separator === -1) continue;
      const key = line.slice(0, separator).trim().toLowerCase();
      const value = line.slice(separator + 1).trim();
      if (key === 'title') title = value;
      else if (key === 'category') category = value;
      else if (key === 'tags') {
        tags = value
          .split(',')
          .map((tag) => tag.trim().toLowerCase())
          .filter(Boolean);
      }
    }
  }

  return {
    docId: fileName.replace(/\.md$/i, '').toLowerCase().replace(/[^a-z0-9-]/g, '-'),
    title,
    category,
    tags,
    content: content.trim(),
  };
}

/** Loads and parses every markdown file in the knowledge directory. */
export async function loadKnowledgeDocs(dir: string = knowledgeBaseDir): Promise<ParsedDoc[]> {
  let entries: string[];
  try {
    entries = await fs.readdir(dir);
  } catch (error) {
    log.warn({ err: (error as Error).message, dir }, 'Knowledge directory not readable');
    return [];
  }

  const markdownFiles = entries.filter((file) => file.toLowerCase().endsWith('.md'));
  const docs: ParsedDoc[] = [];

  for (const file of markdownFiles) {
    const raw = await fs.readFile(path.join(dir, file), 'utf8');
    docs.push(parseKnowledgeDoc(file, raw));
  }

  return docs;
}

/**
 * Loads the knowledge base into MongoDB.
 * Idempotent: documents are upserted by `docId`, so re-running is safe.
 */
export async function seedKnowledgeBase(dir: string = knowledgeBaseDir): Promise<number> {
  const docs = await loadKnowledgeDocs(dir);
  if (docs.length === 0) {
    log.warn({ dir }, 'No knowledge documents found; RAG will run without grounding');
    return 0;
  }

  const operations = docs.map((doc) => ({
    updateOne: {
      filter: { docId: doc.docId },
      update: {
        $set: {
          docId: doc.docId,
          title: doc.title,
          category: doc.category,
          tags: doc.tags,
          source: `knowledge_base/${doc.docId}.md`,
          content: doc.content,
          chunks: chunkText(doc.content),
          version: '1',
        },
      },
      upsert: true,
    },
  }));

  await KnowledgeDoc.bulkWrite(operations, { ordered: false });
  log.info({ count: docs.length, dir }, 'Knowledge base seeded');
  return docs.length;
}
