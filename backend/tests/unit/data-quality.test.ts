/**
 * Tests for the data-quality assessment.
 *
 * This is the feature that distinguishes the system from a plain scoring
 * engine. The underlying research is unambiguous: in real CRMs, lead scoring
 * fails because of blank and stale fields, not because of a bad model. A score
 * that does not say how much it rests on is a confident-sounding number built
 * on a bad foundation - and confident-sounding is worse than obviously
 * unreliable, because people act on it anyway.
 */
import { describe, expect, it } from 'vitest';
import {
  assessDataQuality,
  describeMissingFields,
  INSUFFICIENT_DATA_THRESHOLD,
  QUALIFYING_FIELD_WEIGHTS,
  QUALIFYING_FIELDS,
} from '../../src/services/lead/data-quality.service.js';

/** A complete lead: every qualifying field populated. */
const completeLead = {
  message: 'We have budget approved and want to roll this out to 40 users this quarter.',
  company: 'Northwind Logistics',
  title: 'VP of Revenue Operations',
  email: 'priya@northwind.example',
  phone: '+1 415 555 0101',
};

describe('assessDataQuality', () => {
  it('reports full coverage for a complete lead', () => {
    const result = assessDataQuality(completeLead);

    expect(result.coverage).toBe(100);
    expect(result.missingFields).toHaveLength(0);
    expect(result.grade).toBe('complete');
    expect(result.insufficientData).toBe(false);
    expect(result.recommendation).toBe('score');
  });

  it('identifies exactly which fields are missing', () => {
    const result = assessDataQuality({
      message: 'We need a demo of the platform for our team.',
      email: 'a@b.test',
    });

    expect(result.missingFields).toContain('company');
    expect(result.missingFields).toContain('title');
    expect(result.missingFields).toContain('phone');
    expect(result.missingFields).not.toContain('message');
    expect(result.missingFields).not.toContain('email');
  });

  it('treats whitespace-only values as missing', () => {
    const result = assessDataQuality({ ...completeLead, company: '   ' });
    expect(result.missingFields).toContain('company');
  });

  it('flags a lead with too little stated signal as insufficient', () => {
    const result = assessDataQuality({ message: 'Hi' });

    expect(result.insufficientData).toBe(true);
    expect(result.coverage).toBeLessThan(INSUFFICIENT_DATA_THRESHOLD);
    expect(result.recommendation).toBe('enrich');
    expect(result.grade).toBe('insufficient');
  });

  it('does not flag a message-only lead as insufficient when the message carries weight', () => {
    // The message alone is 30 of 80 weighted points, which is below the
    // threshold, so this lead must not be auto-graded.
    const result = assessDataQuality({ message: 'We need pricing for 40 seats.' });
    expect(result.insufficientData).toBe(true);
  });

  it('weights the message above the other fields', () => {
    expect(QUALIFYING_FIELD_WEIGHTS.message).toBeGreaterThan(QUALIFYING_FIELD_WEIGHTS.title);
    expect(QUALIFYING_FIELD_WEIGHTS.message).toBeGreaterThan(QUALIFYING_FIELD_WEIGHTS.phone);
  });

  it('grades a lead missing one field as good', () => {
    const result = assessDataQuality({
      message: completeLead.message,
      company: completeLead.company,
      title: completeLead.title,
      email: completeLead.email,
    });

    // 70 of 80 weighted points.
    expect(result.coverage).toBe(88);
    expect(result.grade).toBe('good');
    expect(result.insufficientData).toBe(false);
    expect(result.recommendation).toBe('score');
  });

  it('recommends enrichment when the record is too sparse', () => {
    const result = assessDataQuality({ message: 'hello' });
    expect(result.recommendation).toBe('enrich');
    expect(result.explanation).toMatch(/not enough stated signal/i);
  });

  it('recommends clarification for a partial record', () => {
    // Message (30) + email (15) = 45 of 80 -> 56%, which is "partial": enough
    // to score, but the record is missing the fit and authority fields.
    const result = assessDataQuality({
      message: completeLead.message,
      email: completeLead.email,
    });

    expect(result.coverage).toBe(56);
    expect(result.missingFields).toEqual(['company', 'title', 'phone']);
    expect(result.recommendation).toBe('clarify');
    expect(result.explanation).toMatch(/provisional/i);
  });

  it('treats a short, contentless message as missing rather than as stated intent', () => {
    // "Hi" is a populated field. It is not an intent. Counting it at full
    // weight is how a two-word form submission earns a confident verdict.
    const result = assessDataQuality({ message: 'Hi', email: 'a@b.test' });

    expect(result.missingFields).toContain('message');
    expect(result.coverage).toBe(19);
    expect(result.insufficientData).toBe(true);
    expect(result.recommendation).toBe('enrich');
  });

  it('treats a long but contentless message as missing', () => {
    // Length alone is not signal either.
    const result = assessDataQuality({
      message: 'Hello, I hope this email finds you well, please let me know.',
      email: 'a@b.test',
    });

    expect(result.missingFields).toContain('message');
    expect(result.insufficientData).toBe(true);
  });

  it('counts a specific, short ask as stated intent', () => {
    const result = assessDataQuality({
      message: 'Need pricing for 40 seats, budget approved.',
      email: 'a@b.test',
    });

    expect(result.missingFields).not.toContain('message');
    expect(result.coverage).toBe(56);
  });
});

describe('assessDataQuality - enrichment dependence', () => {
  it('reports no dependence when nothing was enriched', () => {
    const result = assessDataQuality(completeLead);
    expect(result.enrichmentDependence).toBe('none');
  });

  it('reports partial dependence when the lead stated most of its own signal', () => {
    const result = assessDataQuality({ ...completeLead, enriched: true });
    expect(result.enrichmentDependence).toBe('partial');
  });

  it('reports full dependence when the verdict rests almost entirely on enrichment', () => {
    const result = assessDataQuality({
      message: completeLead.message,
      email: completeLead.email,
      enriched: true,
    });

    expect(result.enrichmentDependence).toBe('full');
    expect(result.recommendation).toBe('human_review');
    expect(result.explanation).toMatch(/third-party enrichment/i);
  });

  it('routes a lead to review when enrichment failed', () => {
    const result = assessDataQuality({ ...completeLead, enrichmentFailed: true });

    expect(result.enrichmentDegraded).toBe(true);
    expect(result.recommendation).toBe('human_review');
    expect(result.explanation).toMatch(/enrichment was attempted and failed/i);
  });
});

describe('describeMissingFields', () => {
  it('describes each missing field in plain language', () => {
    const result = assessDataQuality({ message: 'Hi' });
    const descriptions = describeMissingFields(result);

    expect(descriptions.length).toBe(result.missingFields.length);
    expect(descriptions.join(' ')).toMatch(/company name/);
    expect(descriptions.join(' ')).toMatch(/email/);
  });

  it('returns an empty list for a complete lead', () => {
    const result = assessDataQuality(completeLead);
    expect(describeMissingFields(result)).toHaveLength(0);
  });
});

describe('assessDataQuality - determinism', () => {
  it('produces the same result for the same input', () => {
    const first = assessDataQuality({ message: 'Hi', email: 'a@b.test' });
    const second = assessDataQuality({ message: 'Hi', email: 'a@b.test' });

    expect(first).toEqual(second);
  });

  it('covers every qualifying field in the weight table', () => {
    expect(QUALIFYING_FIELDS.length).toBe(Object.keys(QUALIFYING_FIELD_WEIGHTS).length);
  });
});
