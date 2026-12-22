/**
 * Score freshness and enrichment staleness.
 *
 * Two failure modes make a lead score quietly wrong, and neither shows up in
 * the score itself:
 *
 *   1. **Score decay.** A lead scored "Hot" six weeks ago on a demo request
 *      is not a Hot lead today. Without decay, the pipeline fills with stale
 *      high scorers and reps waste time on leads that went cold months ago.
 *      Best-in-class systems reduce a lead's standing as its evidence ages.
 *
 *   2. **Enrichment staleness.** Firmographics decay: people change jobs,
 *      companies reorg, domains change hands. A score derived from
 *      enrichment fetched 200 days ago inherits every one of those errors.
 *
 * Both are surfaced rather than applied silently. The API reports how fresh a
 * score is and whether it should be re-derived, so a rep or an operator can
 * decide - the system does not silently downgrade a customer's pipeline.
 */
import type { LeadCategory } from '../../domain/enums.js';

/** How long a score stays fully fresh. */
export const SCORE_FRESH_DAYS = 14;

/** How long before a score is considered stale and should be re-derived. */
export const SCORE_STALE_DAYS = 45;

/** How long before enrichment data is considered stale and should be re-fetched. */
export const ENRICHMENT_STALE_DAYS = 90;

export type ScoreFreshness = 'fresh' | 'aging' | 'stale' | 'unknown';

export interface ScoreFreshnessAssessment {
  freshness: ScoreFreshness;
  /** Whole days since the score was produced. */
  ageDays: number;
  /** True when the score should be re-derived before it is acted on. */
  needsReanalysis: boolean;
  /** Human-readable explanation. */
  explanation: string;
}

export interface EnrichmentFreshnessAssessment {
  /** True when the enrichment data is old enough to be worth re-fetching. */
  stale: boolean;
  /** Whole days since the enrichment was fetched. */
  ageDays: number | null;
  /** Which provider supplied the data. */
  source: string | null;
  explanation: string;
}

/**
 * Assesses how fresh a lead's AI score is.
 *
 * @param lastAnalyzedAt when the score was produced, if ever
 * @param category the score's category, if any
 * @param now the reference time
 */
export function assessScoreFreshness(
  lastAnalyzedAt: Date | null | undefined,
  category: LeadCategory | null | undefined,
  now: Date = new Date(),
): ScoreFreshnessAssessment {
  if (!lastAnalyzedAt) {
    return {
      freshness: 'unknown',
      ageDays: 0,
      needsReanalysis: false,
      explanation:
        'This lead has never been analysed, so there is no score to age. Analyse it to get a verdict.',
    };
  }

  const ageMs = now.getTime() - lastAnalyzedAt.getTime();
  // A score dated in the future means the clock or the data is wrong. Treat it
  // as brand new rather than as infinitely stale.
  const ageDays = ageMs <= 0 ? 0 : Math.floor(ageMs / 86_400_000);

  if (ageDays >= SCORE_STALE_DAYS) {
    return {
      freshness: 'stale',
      ageDays,
      needsReanalysis: true,
      explanation: `The score is ${ageDays} days old (stale after ${SCORE_STALE_DAYS} days). Re-analyse before acting on it.`,
    };
  }

  if (ageDays >= SCORE_FRESH_DAYS) {
    return {
      freshness: 'aging',
      ageDays,
      needsReanalysis: false,
      explanation: `The score is ${ageDays} days old. It is still usable but worth re-checking.`,
    };
  }

  return {
    freshness: 'fresh',
    ageDays,
    needsReanalysis: false,
    explanation:
      category === null
        ? `Analysed ${ageDays} days ago, but no category was applied.`
        : `The score is ${ageDays} days old and current.`,
  };
}

/**
 * Assesses whether a lead's enrichment data is still trustworthy.
 *
 * @param enrichment the lead's enrichment subdocument
 * @param now the reference time
 */
export function assessEnrichmentFreshness(
  enrichment: { source?: string | null; fetchedAt?: Date | null } | null | undefined,
  now: Date = new Date(),
): EnrichmentFreshnessAssessment {
  if (!enrichment) {
    return {
      stale: false,
      ageDays: null,
      source: null,
      explanation: 'No enrichment data has been fetched for this lead.',
    };
  }

  const source = enrichment.source ?? null;
  const fetchedAt = enrichment.fetchedAt ?? null;

  if (!fetchedAt) {
    return {
      stale: true,
      ageDays: null,
      source,
      explanation: 'The enrichment data has no fetch timestamp, so its age cannot be verified.',
    };
  }

  const ageMs = now.getTime() - fetchedAt.getTime();
  const ageDays = ageMs <= 0 ? 0 : Math.floor(ageMs / 86_400_000);

  if (ageDays >= ENRICHMENT_STALE_DAYS) {
    return {
      stale: true,
      ageDays,
      source,
      explanation: `The enrichment data is ${ageDays} days old (stale after ${ENRICHMENT_STALE_DAYS} days) and may no longer reflect the lead's current role or company.`,
    };
  }

  return {
    stale: false,
    ageDays,
    source,
    explanation: `The enrichment data is ${ageDays} days old.`,
  };
}

/**
 * Computes the decayed standing of a lead's score.
 *
 * A score does not vanish when it ages - it decays toward zero as its
 * evidence goes cold. Fit is left alone deliberately: a company that fits the
 * ICP still fits it a year later, but a demo request from last year says
 * nothing about intent today.
 *
 * The decay is a straight line from `SCORE_FRESH_DAYS` to `SCORE_STALE_DAYS`,
 * which is simple enough to explain to a rep and to audit.
 *
 * @param score the original score, 0-1
 * @param ageDays the age of the score in days
 * @param intentWeight how much of the score is intent (0-1); fit is not decayed
 */
export function decayScore(score: number, ageDays: number, intentWeight = 1): number {
  if (ageDays <= SCORE_FRESH_DAYS) return score;
  if (ageDays >= SCORE_STALE_DAYS) return 0;

  const span = SCORE_STALE_DAYS - SCORE_FRESH_DAYS;
  const remaining = 1 - (ageDays - SCORE_FRESH_DAYS) / span;
  const decayed = score * remaining;
  // Only the intent portion decays; the fit portion holds.
  return Math.max(0, Math.min(1, decayed * intentWeight + score * (1 - intentWeight)));
}
