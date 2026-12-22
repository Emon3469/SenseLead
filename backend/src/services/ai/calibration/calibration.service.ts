/**
 * Calibration of the scoring model against human decisions.
 *
 * A lead-scoring model that is never checked against reality drifts. The
 * best-in-class systems close the loop: every human approval, edit or denial
 * is recorded, and the resulting agreement rate is visible. Without that,
 * "the model is 90% accurate" is a claim nobody can check, and a model that
 * has quietly become useless keeps applying itself to every new lead.
 *
 * This module aggregates the recorded human overrides into a calibration
 * report:
 *
 *   - How often the model and the reviewer agreed.
 *   - Which categories the model over- and under-called.
 *   - Which BANT signals were most often absent when a reviewer disagreed -
 *     the cheapest signal to fix first, because it points at what the model is
 *     failing to see.
 *
 * Everything is derived from the stored `humanOverride` records, so the report
 * always reflects decisions that actually happened.
 */
import type { LeadCategory } from '../../../domain/enums.js';

/** A recorded human decision on an AI verdict. */
export interface HumanDecision {
  /** The category the model proposed. */
  modelCategory: LeadCategory | null;
  /** The category the human settled on, or null when they denied it. */
  finalCategory: LeadCategory | null;
  /** What the human did. */
  action: 'approved' | 'edited' | 'denied';
  /** The model's confidence in its own verdict. */
  modelConfidence: number | null;
  /** Which BANT signals the model reported. */
  signals: Partial<Record<'budget' | 'authority' | 'need' | 'timeline' | 'fit', string>> | null;
}

export interface CalibrationReport {
  /** How many human decisions were available. */
  sampleSize: number;
  /** Share of decisions where the reviewer kept the model's category. */
  agreementRate: number;
  /** Share of decisions where the human changed or rejected the verdict. */
  overrideRate: number;
  /** Breakdown by what the human did. */
  breakdown: {
    approved: number;
    edited: number;
    denied: number;
  };
  /**
   * Where the model was too generous or too harsh.
   *
   * Each entry counts how often the model called a category and how often the
   * human agreed with it.
   */
  perCategory: Array<{
    category: LeadCategory;
    called: number;
    agreed: number;
    accuracy: number;
  }>;
  /**
   * The categories the model called but humans rejected, and the categories it
   * missed that humans restored - the two halves of the miscalibration.
   */
  overCalled: LeadCategory[];
  underCalled: LeadCategory[];
  /**
   * Signals that were most often missing when a reviewer disagreed with the
   * model. The strongest lead on what to improve next.
   */
  frequentlyMissingSignals: Array<{ signal: string; count: number }>;
  /**
   * The average model confidence on decisions it got right versus wrong.
   *
   * A model that is confidently wrong is worse than one that is uncertainly
   * right, and this is how you tell the difference.
   */
  averageConfidenceWhenAgreed: number | null;
  averageConfidenceWhenOverridden: number | null;
  /**
   * Whether there is enough evidence to trust the report at all.
   *
   * A rate computed from three decisions is noise dressed as a metric.
   */
  reliable: boolean;
  explanation: string;
}

/** Below this many decisions the agreement rate is not worth acting on. */
export const MIN_CALIBRATION_SAMPLE = 10;

/**
 * Aggregates human decisions into a calibration report.
 *
 * @param decisions every recorded human decision on an AI verdict
 */
export function buildCalibrationReport(decisions: HumanDecision[]): CalibrationReport {
  const sampleSize = decisions.length;

  const breakdown = { approved: 0, edited: 0, denied: 0 };
  const perCategoryMap = new Map<LeadCategory, { called: number; agreed: number }>();
  const overCalledCount = new Map<LeadCategory, number>();
  const underCalledCount = new Map<LeadCategory, number>();
  const missingSignalCounts = new Map<string, number>();

  let agreed = 0;
  let confidenceSumWhenAgreed = 0;
  let confidenceCountWhenAgreed = 0;
  let confidenceSumWhenOverridden = 0;
  let confidenceCountWhenOverridden = 0;

  for (const decision of decisions) {
    breakdown[decision.action] += 1;

    const wasAgreed =
      decision.action === 'approved' ||
      (decision.action === 'edited' && decision.finalCategory === decision.modelCategory);

    if (wasAgreed) {
      agreed += 1;
      if (typeof decision.modelConfidence === 'number') {
        confidenceSumWhenAgreed += decision.modelConfidence;
        confidenceCountWhenAgreed += 1;
      }
    } else {
      if (typeof decision.modelConfidence === 'number') {
        confidenceSumWhenOverridden += decision.modelConfidence;
        confidenceCountWhenOverridden += 1;
      }

      // The model called something the human rejected or changed.
      if (decision.modelCategory) {
        overCalledCount.set(
          decision.modelCategory,
          (overCalledCount.get(decision.modelCategory) ?? 0) + 1,
        );
      }
      // The human restored a category the model did not choose.
      if (decision.finalCategory) {
        underCalledCount.set(
          decision.finalCategory,
          (underCalledCount.get(decision.finalCategory) ?? 0) + 1,
        );
      }

      // Which signals were missing when the model was wrong?
      for (const signal of ['budget', 'authority', 'need', 'timeline', 'fit'] as const) {
        const value = decision.signals?.[signal];
        if (typeof value !== 'string' || value.trim().length === 0) {
          missingSignalCounts.set(signal, (missingSignalCounts.get(signal) ?? 0) + 1);
        }
      }
    }

    if (decision.modelCategory) {
      const entry = perCategoryMap.get(decision.modelCategory) ?? { called: 0, agreed: 0 };
      entry.called += 1;
      if (wasAgreed) entry.agreed += 1;
      perCategoryMap.set(decision.modelCategory, entry);
    }
  }

  const agreementRate = sampleSize > 0 ? round4(agreed / sampleSize) : 0;
  const overrideRate = sampleSize > 0 ? round4((sampleSize - agreed) / sampleSize) : 0;

  const perCategory = [...perCategoryMap.entries()]
    .map(([category, entry]) => ({
      category,
      called: entry.called,
      agreed: entry.agreed,
      accuracy: entry.called > 0 ? round4(entry.agreed / entry.called) : 0,
    }))
    .sort((a, b) => b.called - a.called);

  // A category is "over-called" when the model proposed it more often than
  // humans agreed with it, and it was proposed at least twice. "Under-called"
  // is the mirror: humans restored it more often than the model proposed it.
  const overCalled = perCategory
    .filter((entry) => entry.called >= 2 && entry.accuracy < 0.6)
    .map((entry) => entry.category);
  const underCalled = [...underCalledCount.entries()]
    .filter(([, count]) => count >= 2)
    .sort((a, b) => b[1] - a[1])
    .map(([category]) => category);

  const frequentlyMissingSignals = [...missingSignalCounts.entries()]
    .map(([signal, count]) => ({ signal, count }))
    .sort((a, b) => b.count - a.count);

  const reliable = sampleSize >= MIN_CALIBRATION_SAMPLE;
  const explanation = buildExplanation({
    sampleSize,
    agreementRate,
    reliable,
    overCalled,
    frequentlyMissingSignals,
  });

  return {
    sampleSize,
    agreementRate,
    overrideRate,
    breakdown,
    perCategory,
    overCalled,
    underCalled,
    frequentlyMissingSignals,
    averageConfidenceWhenAgreed:
      confidenceCountWhenAgreed > 0 ? round4(confidenceSumWhenAgreed / confidenceCountWhenAgreed) : null,
    averageConfidenceWhenOverridden:
      confidenceCountWhenOverridden > 0
        ? round4(confidenceSumWhenOverridden / confidenceCountWhenOverridden)
        : null,
    reliable,
    explanation,
  };
}

/**
 * Writes the human-readable summary of a calibration report.
 *
 * @param input the figures to summarise
 */
function buildExplanation(input: {
  sampleSize: number;
  agreementRate: number;
  reliable: boolean;
  overCalled: LeadCategory[];
  frequentlyMissingSignals: Array<{ signal: string; count: number }>;
}): string {
  if (input.sampleSize === 0) {
    return 'No human decisions have been recorded yet, so there is nothing to calibrate against.';
  }

  const parts: string[] = [];

  if (!input.reliable) {
    parts.push(
      `Only ${input.sampleSize} human decision${input.sampleSize === 1 ? '' : 's'} recorded so far, which is too few to draw a reliable conclusion (${MIN_CALIBRATION_SAMPLE} needed).`,
    );
  } else {
    parts.push(
      `Reviewers agreed with the model on ${Math.round(input.agreementRate * 100)}% of ${input.sampleSize} decisions.`,
    );
  }

  if (input.overCalled.length > 0) {
    parts.push(`The model tends to over-call ${input.overCalled.join(', ')}.`);
  }

  const topMissing = input.frequentlyMissingSignals[0];
  if (topMissing) {
    parts.push(
      `The most frequently absent signal on disputed verdicts is "${topMissing.signal}" (${topMissing.count} of the disputed decisions).`,
    );
  }

  return parts.join(' ');
}

/**
 * Rounds to four decimal places.
 *
 * @param value the number to round
 */
function round4(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}
