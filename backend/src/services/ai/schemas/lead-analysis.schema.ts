/**
 * Structured output contract for the AI analysis.
 *
 * The LLM is asked to return a JSON object matching this shape exactly. The
 * schema is validated with Zod before any value is persisted, so a malformed
 * or partially-hallucinated response can never reach the lead record.
 */
import { z } from 'zod';
import { LEAD_CATEGORIES } from '../../../domain/enums.js';

/** Strict JSON Schema handed to providers that support structured outputs. */
export const leadAnalysisJsonSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['category', 'confidence', 'summary', 'nextAction', 'reasons'],
  properties: {
    category: {
      type: 'string',
      enum: [...LEAD_CATEGORIES],
      description: 'Qualification tier for the lead.',
    },
    confidence: {
      type: 'number',
      minimum: 0,
      maximum: 1,
      description: 'Calibrated confidence in the classification, between 0 and 1.',
    },
    summary: {
      type: 'string',
      maxLength: 600,
      description: 'A concise 1-3 sentence summary of who this lead is and why they matter.',
    },
    nextAction: {
      type: 'string',
      maxLength: 300,
      description: 'A single concrete, actionable next step for a sales rep.',
    },
    reasons: {
      type: 'array',
      minItems: 1,
      maxItems: 8,
      items: { type: 'string', maxLength: 240 },
      description: 'Short evidence-based justifications for the classification.',
    },
    signals: {
      type: 'object',
      additionalProperties: false,
      properties: {
        budget: { type: 'string' },
        authority: { type: 'string' },
        need: { type: 'string' },
        timeline: { type: 'string' },
        fit: { type: 'string' },
      },
      description: 'Optional BANT-style signals supporting the classification.',
    },
    risks: {
      type: 'array',
      maxItems: 5,
      items: { type: 'string', maxLength: 240 },
      description: 'Optional caveats about the lead or the classification.',
    },
  },
} as const;

export const leadAnalysisSchema = z
  .object({
    category: z.enum(LEAD_CATEGORIES, {
      errorMap: () => ({ message: `category must be one of ${LEAD_CATEGORIES.join(', ')}` }),
    }),
    confidence: z
      .number()
      .min(0, 'confidence must be >= 0')
      .max(1, 'confidence must be <= 1')
      .finite('confidence must be a finite number'),
    summary: z.string().min(1, 'summary must not be empty').max(600, 'summary is too long'),
    nextAction: z.string().min(1, 'nextAction must not be empty').max(300, 'nextAction is too long'),
    reasons: z
      .array(z.string().min(1).max(240))
      .min(1, 'at least one reason is required')
      .max(8, 'at most 8 reasons are allowed'),
    signals: z
      .object({
        budget: z.string().max(120).optional(),
        authority: z.string().max(120).optional(),
        need: z.string().max(120).optional(),
        timeline: z.string().max(120).optional(),
        fit: z.string().max(120).optional(),
      })
      .partial()
      .optional(),
    risks: z.array(z.string().min(1).max(240)).max(5).optional(),
  })
  .strict();

export type LeadAnalysis = z.infer<typeof leadAnalysisSchema>;
export type LeadAnalysisSignals = NonNullable<LeadAnalysis['signals']>;

/** Parses raw model output (a JSON string or an already-parsed object). */
export function parseLeadAnalysis(raw: unknown): LeadAnalysis {
  let candidate: unknown = raw;

  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    // Models sometimes wrap JSON in a markdown fence despite instructions.
    const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
    const candidateText = fenced ? fenced[1]! : trimmed;
    try {
      candidate = JSON.parse(candidateText);
    } catch (error) {
      throw new Error(`Model output is not valid JSON: ${(error as Error).message}`);
    }
  }

  return leadAnalysisSchema.parse(candidate);
}

/** Maps a category to its canonical numeric score used for swing detection. */
export function categoryToScore(category: LeadAnalysis['category']): number {
  switch (category) {
    case 'Hot':
      return 1;
    case 'Warm':
      return 0.5;
    case 'Cold':
      return 0;
    default:
      return 0.5;
  }
}
