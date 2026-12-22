/**
 * Evidence and provenance for a lead verdict.
 *
 * A lead score is only trustworthy if a rep can see what it was built from.
 * This module answers three questions the plain score cannot:
 *
 *   1. Which specific fields drove the verdict, and how much did each
 *      contribute?                                  -> `fields`
 *   2. How much of the verdict rests on what the lead
 *      actually told us, versus what a third party
 *      told us about them?                           -> `statedRatio` / `enrichedRatio`
 *   3. Which qualification signals (budget, authority,
 *      need, timeline, fit) were found, and which were
 *      missing?                                      -> `presentSignals` / `missingSignals`
 *
 * The distinction in (2) matters more than it looks. A lead whose company and
 * size came entirely from an enrichment provider has been *characterised*, not
 * *qualified* - and enrichment errors are silently inherited by the score.
 * Recording the split lets the score be audited and lets a reviewer see why a
 * verdict deserves scepticism.
 *
 * Everything here is deterministic and inspectable. A provenance layer that
 * requires a model to explain itself is not a provenance layer.
 */
import { hasSignalfulMessage } from '../../lead/data-quality.service.js';

/** The BANT-style signals the model reports on. */
export const EVIDENCE_SIGNALS = ['budget', 'authority', 'need', 'timeline', 'fit'] as const;

export type EvidenceSignal = (typeof EVIDENCE_SIGNALS)[number];

/** Where a given piece of information came from. */
export type FieldOrigin = 'stated' | 'enriched' | 'absent';

export interface EvidenceField {
  field: string;
  origin: FieldOrigin;
  /** 0-1: how much this field contributed to the verdict. */
  weight: number;
  /** Human-readable note on what the field contributed. */
  detail: string;
}

export interface LeadEvidence {
  fields: EvidenceField[];
  statedRatio: number;
  enrichedRatio: number;
  presentSignals: EvidenceSignal[];
  missingSignals: EvidenceSignal[];
}

export interface EvidenceInput {
  /** The lead's own fields, as the customer supplied them. */
  stated: {
    message?: string | null;
    company?: string | null;
    title?: string | null;
    email?: string | null;
    phone?: string | null;
  };
  /** The firmographics a third party reported. */
  enrichment?: {
    source?: string | null;
    companyName?: string | null;
    companySize?: string | null;
    industry?: string | null;
    location?: string | null;
    technologies?: string[] | null;
    seniority?: string | null;
    fetchedAt?: Date | null;
  } | null;
  /** The model's structured output, when a model produced one. */
  signals?: Partial<Record<EvidenceSignal, string>> | null;
  /** The model's confidence in the verdict, 0-1. */
  confidence?: number | null;
}

/**
 * How much each field can contribute to a verdict, in the same spirit as the
 * data-quality rubric: a rep should be able to read this table and predict
 * roughly what the model will say.
 */
const FIELD_CAPACITY: Record<string, number> = {
  message: 0.4,
  company: 0.18,
  title: 0.16,
  industry: 0.14,
  companySize: 0.12,
  email: 0.08,
  phone: 0.05,
  location: 0.06,
  seniority: 0.07,
  technologies: 0.04,
};

/**
 * Builds the evidence record for a verdict.
 *
 * @param input the lead's stated fields, the enrichment result and the model's
 *   structured signals
 */
export function buildEvidence(input: EvidenceInput): LeadEvidence {
  const fields: EvidenceField[] = [];
  const stated = input.stated ?? {};
  const enrichment = input.enrichment ?? null;

  // ── Stated fields ───────────────────────────────────────────────────────
  const messageIsSignalful = hasSignalfulMessage(stated.message);
  pushField(fields, 'message', 'stated', stated.message, messageIsSignalful, {
    stated: 'The lead described their own situation.',
    absent: 'No stated intent on the record.',
  });

  pushField(fields, 'title', 'stated', stated.title, Boolean(stated.title?.trim()), {
    stated: 'Job title supplied by the lead.',
    absent: 'No job title supplied by the lead.',
  });

  pushField(fields, 'email', 'stated', stated.email, Boolean(stated.email?.trim()), {
    stated: 'Contact address supplied by the lead.',
    absent: 'No contact address supplied by the lead.',
  });

  pushField(fields, 'phone', 'stated', stated.phone, Boolean(stated.phone?.trim()), {
    stated: 'Phone number supplied by the lead.',
    absent: 'No phone number supplied by the lead.',
  });

  // ── Enriched fields ─────────────────────────────────────────────────────
  // Only recorded when the lead did *not* state the same thing. When both
  // exist, the stated value wins - a customer's own company name is more
  // reliable than a third party's.
  if (enrichment) {
    const provider = enrichment.source ?? 'the enrichment provider';

    // `company` is resolved once, here, because it can come from either
    // source. Recording it twice would leave two competing entries for the
    // same field and make the stated/enriched ratios ambiguous.
    const hasStatedCompany = Boolean(stated.company?.trim());
    const hasEnrichedCompany = Boolean(enrichment.companyName?.trim());
    if (hasStatedCompany) {
      fields.push({
        field: 'company',
        origin: 'stated',
        weight: 0,
        detail: `Company named by the lead (the lead's own value takes precedence over ${provider}).`,
      });
    } else if (hasEnrichedCompany) {
      fields.push({
        field: 'company',
        origin: 'enriched',
        weight: 0,
        detail: `Company identity supplied by ${provider}.`,
      });
    } else {
      fields.push({
        field: 'company',
        origin: 'absent',
        weight: 0,
        detail: 'No company named by the lead and none available from enrichment.',
      });
    }

    pushEnrichedField(fields, 'companySize', null, enrichment.companySize, provider, {
      enriched: 'Company size supplied by enrichment.',
      stated: 'Company size was stated by the lead.',
    });

    pushEnrichedField(fields, 'industry', null, enrichment.industry, provider, {
      enriched: 'Industry supplied by enrichment.',
      stated: 'Industry was stated by the lead.',
    });

    pushEnrichedField(fields, 'location', null, enrichment.location, provider, {
      enriched: 'Location supplied by enrichment.',
      stated: 'Location was stated by the lead.',
    });

    pushEnrichedField(fields, 'seniority', null, enrichment.seniority, provider, {
      enriched: 'Seniority inferred by enrichment.',
      stated: 'Seniority was stated by the lead.',
    });

    const technologies = enrichment.technologies ?? [];
    pushEnrichedField(
      fields,
      'technologies',
      null,
      technologies.length > 0 ? technologies.join(', ') : null,
      provider,
      {
        enriched: `Technology stack supplied by enrichment (${technologies.length} entries).`,
        stated: 'Technology stack was stated by the lead.',
      },
    );
  } else {
    // Without enrichment the company can only come from the lead.
    pushField(fields, 'company', 'stated', stated.company, Boolean(stated.company?.trim()), {
      stated: 'Company named by the lead.',
      absent: 'No company named by the lead.',
    });
  }

  // ── Weight the fields against the model's own confidence ───────────────
  const confidence = typeof input.confidence === 'number' ? input.confidence : 0.5;
  const totalCapacity = fields.reduce(
    (sum, field) => sum + (FIELD_CAPACITY[field.field] ?? 0),
    0,
  );

  for (const field of fields) {
    // An absent field contributes nothing. It is listed so a reviewer can
    // see what was *missing*, but it must not dilute the weights of the
    // fields that were actually present.
    if (field.origin === 'absent') {
      field.weight = 0;
      continue;
    }
    const capacity = FIELD_CAPACITY[field.field] ?? 0.05;
    // A field's weight is its share of the available capacity, scaled by how
    // confident the model was. A low-confidence verdict means every field
    // contributes less, which is exactly what a reviewer needs to see.
    field.weight = round4(totalCapacity > 0 ? (capacity / totalCapacity) * confidence : 0);
  }

  // ── Split stated vs enriched ───────────────────────────────────────────
  const statedWeight = sumWeight(fields, 'stated');
  const enrichedWeight = sumWeight(fields, 'enriched');
  const totalWeight = statedWeight + enrichedWeight;

  // ── Which signals were found ───────────────────────────────────────────
  const signals = input.signals ?? {};
  const presentSignals: EvidenceSignal[] = [];
  const missingSignals: EvidenceSignal[] = [];
  for (const signal of EVIDENCE_SIGNALS) {
    const value = signals[signal];
    if (typeof value === 'string' && value.trim().length > 0) {
      presentSignals.push(signal);
    } else {
      missingSignals.push(signal);
    }
  }

  return {
    fields,
    statedRatio: totalWeight > 0 ? round4(statedWeight / totalWeight) : 0,
    enrichedRatio: totalWeight > 0 ? round4(enrichedWeight / totalWeight) : 0,
    presentSignals,
    missingSignals,
  };
}

/**
 * Adds a field to the evidence list.
 *
 * @param fields the list being built
 * @param name the field name
 * @param origin where the value came from
 * @param value the raw value
 * @param present whether the value actually carries information
 * @param details the wording to use for present/absent
 */
function pushField(
  fields: EvidenceField[],
  name: string,
  origin: FieldOrigin,
  value: string | null | undefined,
  present: boolean,
  details: { stated: string; absent: string },
): void {
  fields.push({
    field: name,
    origin: present ? origin : 'absent',
    weight: 0,
    detail: present ? details.stated : details.absent,
  });
}

/**
 * Adds an enrichment-derived field, unless the lead already stated it.
 *
 * @param fields the list being built
 * @param name the field name
 * @param statedValue the value the lead supplied, if any
 * @param enrichedValue the value enrichment supplied, if any
 * @param provider the enrichment provider's name
 * @param details the wording to use for each case
 */
function pushEnrichedField(
  fields: EvidenceField[],
  name: string,
  statedValue: string | null | undefined,
  enrichedValue: string | null | undefined,
  provider: string,
  details: { enriched: string; stated: string },
): void {
  const hasEnriched = Boolean(enrichedValue && enrichedValue.trim().length > 0);
  const hasStated = Boolean(statedValue && statedValue.trim().length > 0);

  if (hasEnriched && !hasStated) {
    fields.push({ field: name, origin: 'enriched', weight: 0, detail: details.enriched });
    return;
  }
  if (hasStated) {
    // The stated version is already recorded; enrichment adds nothing here.
    return;
  }
  fields.push({ field: name, origin: 'absent', weight: 0, detail: 'Not available from any source.' });
}

/**
 * Sums the weights of every field with the given origin.
 *
 * @param fields the evidence fields
 * @param origin the origin to sum
 */
function sumWeight(fields: EvidenceField[], origin: FieldOrigin): number {
  return fields
    .filter((field) => field.origin === origin)
    .reduce((sum, field) => sum + field.weight, 0);
}

/**
 * Rounds to four decimal places.
 *
 * @param value the number to round
 */
function round4(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}
