/**
 * Human-in-the-loop (HITL) policy engine.
 *
 * The policy is deliberately declarative: it maps a proposed verdict to a
 * decision (auto-apply / require approval / reject) together with the reason.
 * Making it data-driven rather than scattered `if`s means the thresholds can be
 * tuned by config and the decision is fully auditable.
 *
 * Policy inputs:
 *  - the proposed category and confidence
 *  - the previous category (to detect a large swing)
 *  - whether guardrails flagged anything
 *  - whether the enrichment data was available
 */
import { config } from '../../../config/index.js';
import { CATEGORY_SCORES, type LeadCategory } from '../../../domain/enums.js';

export type HitlDecision = 'auto_apply' | 'require_approval' | 'reject';

export interface HitlEvaluation {
  decision: HitlDecision;
  reason: string | null;
  /** Human-readable list of every rule that fired. */
  triggeredRules: string[];
}

export interface HitlInput {
  category: LeadCategory;
  confidence: number;
  previousCategory?: LeadCategory | null;
  previousScore?: number | null;
  /** True when any guardrail violation was detected. */
  guardrailViolations?: string[];
  /** True when the lead could not be enriched. */
  unenriched?: boolean;
  /** True when the provider output failed schema validation. */
  schemaInvalid?: boolean;
}

export interface HitlPolicy {
  confidenceFloor: number;
  hotApprovalThreshold: number;
  scoreSwingThreshold: number;
}

export function defaultPolicy(): HitlPolicy {
  return {
    confidenceFloor: config.ai.confidenceFloor,
    hotApprovalThreshold: config.ai.hotApprovalThreshold,
    scoreSwingThreshold: config.ai.scoreSwingThreshold,
  };
}

/**
 * Evaluates the HITL policy.
 *
 * Rules, in evaluation order:
 *  1. Schema-invalid output is always rejected.
 *  2. A guardrail violation (injection / PII leak) forces human review.
 *  3. Confidence below the floor is rejected (we cannot act on a guess).
 *  4. A "Hot" verdict with confidence at or above the hot threshold requires
 *     human approval — Hot drives routing, so it is the highest-impact call.
 *  5. A large swing versus the previous category requires human approval.
 *  6. Everything else is auto-applied.
 */
export function evaluateHitl(input: HitlInput, policy: HitlPolicy = defaultPolicy()): HitlEvaluation {
  const triggeredRules: string[] = [];

  if (input.schemaInvalid) {
    triggeredRules.push('schema_invalid');
    return {
      decision: 'reject',
      reason: 'Model output did not satisfy the required JSON schema; no verdict was recorded.',
      triggeredRules,
    };
  }

  const violations = input.guardrailViolations ?? [];
  if (violations.length > 0) {
    triggeredRules.push('guardrail_violation');
    return {
      decision: 'require_approval',
      reason: `Guardrail violations detected: ${violations.join(', ')}. A human must review before this is applied.`,
      triggeredRules,
    };
  }

  if (input.confidence < policy.confidenceFloor) {
    triggeredRules.push('low_confidence');
    return {
      decision: 'reject',
      reason: `Confidence ${input.confidence.toFixed(2)} is below the ${policy.confidenceFloor.toFixed(2)} floor; the model is not confident enough to score this lead.`,
      triggeredRules,
    };
  }

  if (
    input.category === 'Hot' &&
    input.confidence >= policy.hotApprovalThreshold
  ) {
    triggeredRules.push('high_impact_hot');
    return {
      decision: 'require_approval',
      reason: `A confident "Hot" verdict (${input.confidence.toFixed(2)}) changes routing priority and requires human approval.`,
      triggeredRules,
    };
  }

  if (input.previousCategory) {
    const previousScore = input.previousScore ?? CATEGORY_SCORES[input.previousCategory];
    const proposedScore = CATEGORY_SCORES[input.category];
    const swing = Math.abs(proposedScore - previousScore);
    if (swing >= policy.scoreSwingThreshold) {
      triggeredRules.push('large_score_swing');
      return {
        decision: 'require_approval',
        reason: `The category moved from ${input.previousCategory} to ${input.category} (a swing of ${swing.toFixed(2)}), which exceeds the ${policy.scoreSwingThreshold.toFixed(2)} threshold.`,
        triggeredRules,
      };
    }
  }

  return { decision: 'auto_apply', reason: null, triggeredRules };
}
