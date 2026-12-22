/**
 * Unit tests for the evidence, freshness and calibration layers.
 *
 * These three modules exist to make a lead verdict defensible: the evidence
 * layer says what the verdict was built from, the freshness layer says how
 * old that basis is, and the calibration layer says how well the model has
 * actually performed against human decisions.
 */
import { describe, it, expect } from 'vitest';
import { buildEvidence, EVIDENCE_SIGNALS } from '../../src/services/ai/evidence/evidence.service.js';
import {
  assessScoreFreshness,
  assessEnrichmentFreshness,
  decayScore,
  SCORE_FRESH_DAYS,
  SCORE_STALE_DAYS,
  ENRICHMENT_STALE_DAYS,
} from '../../src/services/lead/freshness.service.js';
import {
  buildCalibrationReport,
  MIN_CALIBRATION_SAMPLE,
} from '../../src/services/ai/calibration/calibration.service.js';

const NOW = new Date('2026-03-01T00:00:00.000Z');

/**
 * Builds a date N days before the reference time.
 *
 * @param days how many days back
 */
function daysAgo(days: number): Date {
  return new Date(NOW.getTime() - days * 86_400_000);
}

describe('evidence service', () => {
  it('attributes a stated field as stated', () => {
    const evidence = buildEvidence({
      stated: { company: 'Acme Ltd', email: 'a@b.test' },
      confidence: 0.9,
    });

    const company = evidence.fields.find((field) => field.field === 'company');
    expect(company?.origin).toBe('stated');
    expect(company?.weight).toBeGreaterThan(0);
  });

  it('marks an absent field as absent rather than dropping it', () => {
    const evidence = buildEvidence({
      stated: { company: 'Acme Ltd' },
      confidence: 0.8,
    });

    const title = evidence.fields.find((field) => field.field === 'title');
    expect(title?.origin).toBe('absent');
    expect(title?.weight).toBe(0);
  });

  it('does not count a contentless message as stated intent', () => {
    const evidence = buildEvidence({
      stated: { message: 'Hi', email: 'a@b.test' },
      confidence: 0.8,
    });

    const message = evidence.fields.find((field) => field.field === 'message');
    expect(message?.origin).toBe('absent');
  });

  it('counts a specific ask as stated intent', () => {
    const evidence = buildEvidence({
      stated: { message: 'We need a demo and pricing for 40 seats.', email: 'a@b.test' },
      confidence: 0.8,
    });

    const message = evidence.fields.find((field) => field.field === 'message');
    expect(message?.origin).toBe('stated');
  });

  it('attributes enrichment-only fields to the provider, not the lead', () => {
    const evidence = buildEvidence({
      stated: { email: 'a@b.test' },
      enrichment: {
        source: 'hunter.io',
        companyName: 'Acme Ltd',
        companySize: '51-200',
        industry: 'SaaS',
      },
      confidence: 0.8,
    });

    const industry = evidence.fields.find((field) => field.field === 'industry');
    expect(industry?.origin).toBe('enriched');

    const company = evidence.fields.find((field) => field.field === 'company');
    expect(company?.origin).toBe('enriched');
  });

  it('prefers the lead-stated company over the enriched one', () => {
    const evidence = buildEvidence({
      stated: { company: 'Acme Ltd' },
      enrichment: { source: 'hunter.io', companyName: 'Acme Holdings BV' },
      confidence: 0.8,
    });

    const company = evidence.fields.find((field) => field.field === 'company');
    expect(company?.origin).toBe('stated');
    expect(company?.detail).toMatch(/takes precedence/i);
  });

  it('splits the verdict between stated and enriched contributions', () => {
    const evidence = buildEvidence({
      stated: { message: 'We need a demo for 40 seats.', company: 'Acme Ltd', title: 'CTO' },
      enrichment: { source: 'hunter.io', industry: 'SaaS', companySize: '51-200' },
      confidence: 0.9,
    });

    expect(evidence.statedRatio).toBeGreaterThan(0);
    expect(evidence.enrichedRatio).toBeGreaterThan(0);
    // The two ratios describe the same split and must not both be dominant.
    expect(Math.abs(evidence.statedRatio + evidence.enrichedRatio - 1)).toBeLessThan(0.001);
    // The lead said more than enrichment added.
    expect(evidence.statedRatio).toBeGreaterThan(evidence.enrichedRatio);
  });

  it('reports a lead with no enrichment as fully stated', () => {
    const evidence = buildEvidence({
      stated: { message: 'We need a demo for 40 seats.', company: 'Acme Ltd' },
      confidence: 0.9,
    });

    expect(evidence.enrichedRatio).toBe(0);
    expect(evidence.statedRatio).toBe(1);
  });

  it('scales field weights with the model confidence', () => {
    const confident = buildEvidence({
      stated: { message: 'We need a demo for 40 seats.', company: 'Acme Ltd' },
      confidence: 0.95,
    });
    const unsure = buildEvidence({
      stated: { message: 'We need a demo for 40 seats.', company: 'Acme Ltd' },
      confidence: 0.2,
    });

    const confidentWeight = confident.fields
      .filter((field) => field.origin === 'stated')
      .reduce((sum, field) => sum + field.weight, 0);
    const unsureWeight = unsure.fields
      .filter((field) => field.origin === 'stated')
      .reduce((sum, field) => sum + field.weight, 0);

    expect(confidentWeight).toBeGreaterThan(unsureWeight);
  });

  it('separates present signals from missing ones', () => {
    const evidence = buildEvidence({
      stated: { message: 'We need a demo for 40 seats.' },
      signals: { budget: 'approved for Q3', need: 'wants a demo' },
      confidence: 0.8,
    });

    expect(evidence.presentSignals).toContain('budget');
    expect(evidence.presentSignals).toContain('need');
    expect(evidence.missingSignals).toContain('authority');
    expect(evidence.missingSignals).toContain('timeline');
    expect(evidence.presentSignals.length + evidence.missingSignals.length).toBe(
      EVIDENCE_SIGNALS.length,
    );
  });

  it('treats a blank signal string as missing', () => {
    const evidence = buildEvidence({
      stated: { message: 'We need a demo for 40 seats.' },
      signals: { budget: '   ' },
      confidence: 0.8,
    });

    expect(evidence.presentSignals).not.toContain('budget');
    expect(evidence.missingSignals).toContain('budget');
  });

  it('produces a usable report with no inputs at all', () => {
    const evidence = buildEvidence({ stated: {} });

    expect(evidence.fields.length).toBeGreaterThan(0);
    expect(evidence.statedRatio).toBe(0);
    expect(evidence.enrichedRatio).toBe(0);
    expect(evidence.missingSignals.length).toBe(EVIDENCE_SIGNALS.length);
  });
});

describe('score freshness', () => {
  it('reports a never-analysed lead as unknown', () => {
    const result = assessScoreFreshness(null, null, NOW);

    expect(result.freshness).toBe('unknown');
    expect(result.needsReanalysis).toBe(false);
    expect(result.explanation).toMatch(/never been analysed/i);
  });

  it('reports a recent score as fresh', () => {
    const result = assessScoreFreshness(daysAgo(2), 'Hot', NOW);

    expect(result.freshness).toBe('fresh');
    expect(result.ageDays).toBe(2);
    expect(result.needsReanalysis).toBe(false);
  });

  it('reports a score past the fresh window as aging', () => {
    const result = assessScoreFreshness(daysAgo(SCORE_FRESH_DAYS + 1), 'Hot', NOW);

    expect(result.freshness).toBe('aging');
    expect(result.needsReanalysis).toBe(false);
  });

  it('reports a score past the stale window as needing re-analysis', () => {
    const result = assessScoreFreshness(daysAgo(SCORE_STALE_DAYS + 1), 'Hot', NOW);

    expect(result.freshness).toBe('stale');
    expect(result.needsReanalysis).toBe(true);
    expect(result.explanation).toMatch(/re-analyse/i);
  });

  it('treats a future-dated score as brand new rather than infinitely stale', () => {
    const future = new Date(NOW.getTime() + 86_400_000);
    const result = assessScoreFreshness(future, 'Hot', NOW);

    expect(result.freshness).toBe('fresh');
    expect(result.ageDays).toBe(0);
  });

  it('decays a score toward zero as it ages', () => {
    const fresh = decayScore(1, 0);
    const mid = decayScore(1, Math.round((SCORE_FRESH_DAYS + SCORE_STALE_DAYS) / 2));
    const old = decayScore(1, SCORE_STALE_DAYS + 1);

    expect(fresh).toBe(1);
    expect(mid).toBeLessThan(1);
    expect(mid).toBeGreaterThan(0);
    expect(old).toBe(0);
  });

  it('leaves the fit portion of a score intact while intent decays', () => {
    const decayed = decayScore(1, SCORE_STALE_DAYS - 1, 0.5);

    // Half the score is fit, which does not decay.
    expect(decayed).toBeGreaterThan(0.4);
    expect(decayed).toBeLessThan(0.6);
  });

  it('never decays a score below zero or above one', () => {
    expect(decayScore(1, 10_000)).toBe(0);
    expect(decayScore(0, 0)).toBe(0);
  });
});

describe('enrichment freshness', () => {
  it('reports no enrichment at all', () => {
    const result = assessEnrichmentFreshness(null, NOW);

    expect(result.stale).toBe(false);
    expect(result.ageDays).toBeNull();
    expect(result.source).toBeNull();
  });

  it('treats enrichment without a fetch timestamp as stale', () => {
    const result = assessEnrichmentFreshness({ source: 'hunter.io', fetchedAt: null }, NOW);

    expect(result.stale).toBe(true);
    expect(result.explanation).toMatch(/cannot be verified/i);
  });

  it('treats recent enrichment as current', () => {
    const result = assessEnrichmentFreshness(
      { source: 'hunter.io', fetchedAt: daysAgo(5) },
      NOW,
    );

    expect(result.stale).toBe(false);
    expect(result.ageDays).toBe(5);
    expect(result.source).toBe('hunter.io');
  });

  it('treats enrichment past the stale window as stale', () => {
    const result = assessEnrichmentFreshness(
      { source: 'hunter.io', fetchedAt: daysAgo(ENRICHMENT_STALE_DAYS + 1) },
      NOW,
    );

    expect(result.stale).toBe(true);
    expect(result.explanation).toMatch(/stale/i);
  });
});

describe('calibration report', () => {
  it('reports nothing to calibrate when there are no decisions', () => {
    const report = buildCalibrationReport([]);

    expect(report.sampleSize).toBe(0);
    expect(report.reliable).toBe(false);
    expect(report.explanation).toMatch(/no human decisions/i);
  });

  it('does not claim reliability from a handful of decisions', () => {
    const report = buildCalibrationReport([
      { modelCategory: 'Hot', finalCategory: 'Hot', action: 'approved', modelConfidence: 0.9, signals: null },
    ]);

    expect(report.sampleSize).toBe(1);
    expect(report.reliable).toBe(false);
    expect(report.explanation).toMatch(/too few/i);
  });

  it('becomes reliable once enough decisions exist', () => {
    const decisions = Array.from({ length: MIN_CALIBRATION_SAMPLE }, () => ({
      modelCategory: 'Hot' as const,
      finalCategory: 'Hot' as const,
      action: 'approved' as const,
      modelConfidence: 0.9,
      signals: null,
    }));
    const report = buildCalibrationReport(decisions);

    expect(report.reliable).toBe(true);
    expect(report.agreementRate).toBe(1);
  });

  it('counts an edit that kept the same category as agreement', () => {
    const report = buildCalibrationReport([
      { modelCategory: 'Hot', finalCategory: 'Hot', action: 'edited', modelConfidence: 0.8, signals: null },
    ]);

    expect(report.agreementRate).toBe(1);
    expect(report.breakdown.edited).toBe(1);
  });

  it('counts an edit that changed the category as a disagreement', () => {
    const report = buildCalibrationReport([
      { modelCategory: 'Hot', finalCategory: 'Warm', action: 'edited', modelConfidence: 0.8, signals: null },
    ]);

    expect(report.agreementRate).toBe(0);
    expect(report.overrideRate).toBe(1);
  });

  it('identifies a category the model over-calls', () => {
    const decisions = Array.from({ length: 8 }, () => ({
      modelCategory: 'Hot' as const,
      finalCategory: 'Cold' as const,
      action: 'edited' as const,
      modelConfidence: 0.9,
      signals: null,
    }));
    const report = buildCalibrationReport(decisions);

    expect(report.overCalled).toContain('Hot');
    expect(report.explanation).toMatch(/over-call/i);
  });

  it('identifies a category humans restore that the model misses', () => {
    const decisions = Array.from({ length: 8 }, () => ({
      modelCategory: 'Cold' as const,
      finalCategory: 'Warm' as const,
      action: 'edited' as const,
      modelConfidence: 0.4,
      signals: null,
    }));
    const report = buildCalibrationReport(decisions);

    expect(report.underCalled).toContain('Warm');
  });

  it('reports the signals most often missing on disputed verdicts', () => {
    const decisions = Array.from({ length: 6 }, () => ({
      modelCategory: 'Hot' as const,
      finalCategory: 'Cold' as const,
      action: 'edited' as const,
      modelConfidence: 0.8,
      signals: { budget: 'approved' },
    }));
    const report = buildCalibrationReport(decisions);

    expect(report.frequentlyMissingSignals[0]?.signal).toBe('authority');
    expect(report.frequentlyMissingSignals[0]?.count).toBe(6);
  });

  it('compares average confidence on agreed and overridden verdicts', () => {
    const decisions = [
      { modelCategory: 'Hot' as const, finalCategory: 'Hot' as const, action: 'approved' as const, modelConfidence: 0.9, signals: null },
      { modelCategory: 'Hot' as const, finalCategory: 'Cold' as const, action: 'edited' as const, modelConfidence: 0.95, signals: null },
    ];
    const report = buildCalibrationReport(decisions);

    expect(report.averageConfidenceWhenAgreed).toBe(0.9);
    expect(report.averageConfidenceWhenOverridden).toBe(0.95);
  });

  it('reports per-category accuracy', () => {
    const decisions = [
      { modelCategory: 'Hot' as const, finalCategory: 'Hot' as const, action: 'approved' as const, modelConfidence: 0.9, signals: null },
      { modelCategory: 'Hot' as const, finalCategory: 'Cold' as const, action: 'edited' as const, modelConfidence: 0.8, signals: null },
    ];
    const report = buildCalibrationReport(decisions);

    const hot = report.perCategory.find((entry) => entry.category === 'Hot');
    expect(hot?.called).toBe(2);
    expect(hot?.agreed).toBe(1);
    expect(hot?.accuracy).toBe(0.5);
  });
});
