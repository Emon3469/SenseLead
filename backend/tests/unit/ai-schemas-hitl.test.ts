import { describe, expect, it } from 'vitest';
import {
  categoryToScore,
  leadAnalysisSchema,
  parseLeadAnalysis,
} from '../../src/services/ai/schemas/lead-analysis.schema.js';
import {
  evaluateHitl,
  type HitlPolicy,
} from '../../src/services/ai/hitl/hitl-policy.js';

const validAnalysis = {
  category: 'Hot' as const,
  confidence: 0.9,
  summary: 'VP Sales at a 400-person SaaS company with approved budget.',
  nextAction: 'Reply within 1 hour and book a 20-minute discovery call.',
  reasons: ['Budget approved for 40 seats.', 'Requesting pricing this quarter.'],
};

describe('leadAnalysisSchema', () => {
  it('accepts a valid analysis', () => {
    const parsed = leadAnalysisSchema.parse(validAnalysis);
    expect(parsed.category).toBe('Hot');
    expect(parsed.reasons).toHaveLength(2);
  });

  it('rejects an unknown category', () => {
    const result = leadAnalysisSchema.safeParse({ ...validAnalysis, category: 'Lukewarm' });
    expect(result.success).toBe(false);
  });

  it('rejects a confidence above 1', () => {
    const result = leadAnalysisSchema.safeParse({ ...validAnalysis, confidence: 1.5 });
    expect(result.success).toBe(false);
  });

  it('rejects a negative confidence', () => {
    const result = leadAnalysisSchema.safeParse({ ...validAnalysis, confidence: -0.1 });
    expect(result.success).toBe(false);
  });

  it('rejects a non-finite confidence', () => {
    const result = leadAnalysisSchema.safeParse({ ...validAnalysis, confidence: Number.NaN });
    expect(result.success).toBe(false);
  });

  it('requires at least one reason', () => {
    const result = leadAnalysisSchema.safeParse({ ...validAnalysis, reasons: [] });
    expect(result.success).toBe(false);
  });

  it('rejects an empty summary', () => {
    const result = leadAnalysisSchema.safeParse({ ...validAnalysis, summary: '' });
    expect(result.success).toBe(false);
  });

  it('rejects an over-long summary', () => {
    const result = leadAnalysisSchema.safeParse({ ...validAnalysis, summary: 'x'.repeat(601) });
    expect(result.success).toBe(false);
  });

  it('rejects unknown top-level keys', () => {
    const result = leadAnalysisSchema.safeParse({ ...validAnalysis, sneaky: 'value' });
    expect(result.success).toBe(false);
  });

  it('accepts optional signals and risks', () => {
    const parsed = leadAnalysisSchema.parse({
      ...validAnalysis,
      signals: { budget: 'approved', authority: 'decision maker' },
      risks: ['No firmographics'],
    });
    expect(parsed.signals?.budget).toBe('approved');
    expect(parsed.risks).toHaveLength(1);
  });
});

describe('parseLeadAnalysis', () => {
  it('parses a JSON string', () => {
    const parsed = parseLeadAnalysis(JSON.stringify(validAnalysis));
    expect(parsed.category).toBe('Hot');
  });

  it('parses a markdown-fenced JSON string', () => {
    const fenced = '```json\n' + JSON.stringify(validAnalysis) + '\n```';
    const parsed = parseLeadAnalysis(fenced);
    expect(parsed.category).toBe('Hot');
  });

  it('parses an already-parsed object', () => {
    const parsed = parseLeadAnalysis(validAnalysis);
    expect(parsed.confidence).toBe(0.9);
  });

  it('throws on malformed JSON', () => {
    expect(() => parseLeadAnalysis('{not json')).toThrow(/not valid JSON/i);
  });

  it('throws when the JSON does not match the schema', () => {
    expect(() => parseLeadAnalysis(JSON.stringify({ category: 'Nope' }))).toThrow();
  });

  it('throws on an empty string', () => {
    expect(() => parseLeadAnalysis('')).toThrow();
  });
});

describe('categoryToScore', () => {
  it('maps Hot to 1', () => {
    expect(categoryToScore('Hot')).toBe(1);
  });

  it('maps Warm to 0.5', () => {
    expect(categoryToScore('Warm')).toBe(0.5);
  });

  it('maps Cold to 0', () => {
    expect(categoryToScore('Cold')).toBe(0);
  });
});

describe('evaluateHitl', () => {
  const policy: HitlPolicy = {
    confidenceFloor: 0.55,
    hotApprovalThreshold: 0.8,
    scoreSwingThreshold: 0.35,
  };

  it('auto-applies a confident Warm verdict', () => {
    const result = evaluateHitl({ category: 'Warm', confidence: 0.7 }, policy);
    expect(result.decision).toBe('auto_apply');
    expect(result.triggeredRules).toHaveLength(0);
  });

  it('requires approval for a confident Hot verdict', () => {
    const result = evaluateHitl({ category: 'Hot', confidence: 0.9 }, policy);
    expect(result.decision).toBe('require_approval');
    expect(result.triggeredRules).toContain('high_impact_hot');
    expect(result.reason).toMatch(/human approval/i);
  });

  it('auto-applies a Hot verdict below the approval threshold', () => {
    const result = evaluateHitl({ category: 'Hot', confidence: 0.6 }, policy);
    expect(result.decision).toBe('auto_apply');
  });

  it('rejects a verdict below the confidence floor', () => {
    const result = evaluateHitl({ category: 'Warm', confidence: 0.2 }, policy);
    expect(result.decision).toBe('reject');
    expect(result.triggeredRules).toContain('low_confidence');
  });

  it('rejects schema-invalid output outright', () => {
    const result = evaluateHitl({ category: 'Hot', confidence: 0.99, schemaInvalid: true }, policy);
    expect(result.decision).toBe('reject');
    expect(result.triggeredRules).toContain('schema_invalid');
  });

  it('requires approval when a guardrail violation is present', () => {
    const result = evaluateHitl(
      { category: 'Warm', confidence: 0.9, guardrailViolations: ['prompt_injection_detected'] },
      policy,
    );
    expect(result.decision).toBe('require_approval');
    expect(result.triggeredRules).toContain('guardrail_violation');
  });

  it('requires approval for a large swing from the previous category', () => {
    const result = evaluateHitl(
      { category: 'Hot', confidence: 0.6, previousCategory: 'Cold', previousScore: 0 },
      policy,
    );
    expect(result.decision).toBe('require_approval');
    expect(result.triggeredRules).toContain('large_score_swing');
  });

  it('auto-applies a small swing', () => {
    const result = evaluateHitl(
      { category: 'Warm', confidence: 0.6, previousCategory: 'Hot', previousScore: 0.8 },
      policy,
    );
    expect(result.decision).toBe('auto_apply');
  });

  it('requires approval for a Cold to Warm swing (0.5)', () => {
    // Cold (0) -> Warm (0.5) is a 0.5 swing, above the 0.35 threshold.
    const result = evaluateHitl(
      { category: 'Warm', confidence: 0.6, previousCategory: 'Cold', previousScore: 0 },
      policy,
    );
    expect(result.decision).toBe('require_approval');
    expect(result.triggeredRules).toContain('large_score_swing');
  });

  it('ignores the swing rule when there is no previous category', () => {
    const result = evaluateHitl({ category: 'Warm', confidence: 0.6 }, policy);
    expect(result.decision).toBe('auto_apply');
    expect(result.triggeredRules).not.toContain('large_score_swing');
  });

  it('checks the guardrail rule before the confidence floor', () => {
    const result = evaluateHitl(
      { category: 'Warm', confidence: 0.1, guardrailViolations: ['pii_detected_in_input'] },
      policy,
    );
    expect(result.triggeredRules).toContain('guardrail_violation');
    expect(result.triggeredRules).not.toContain('low_confidence');
  });
});
