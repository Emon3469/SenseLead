/**
 * Data-quality assessment for a lead record.
 *
 * The dominant failure mode in real-world lead scoring is not a bad model - it
 * is bad input. A score computed from a record with blank firmographics is a
 * confident-sounding number built on a bad foundation, and "confident-sounding
 * is worse than obviously unreliable because people act on it anyway".
 *
 * This module makes the trustworthiness of a lead *visible* before a rep acts
 * on it. It answers three questions that a plain category never does:
 *
 *   1. How complete is the record?          -> `coverage`
 *   2. Which fields are missing?            -> `missingFields`
 *   3. How much of the score rests on
 *      enrichment rather than the lead's
 *      own stated intent?                   -> `enrichmentDependence`
 *
 * The first rule is the one that matters: a lead whose record is mostly empty
 * must not receive a confident automated verdict. It should be enriched, or
 * sent to a human, or asked a question - never quietly scored as a Cold lead.
 *
 * The weights below are deliberately simple and inspectable. A scoring rubric
 * that a rep cannot read is a scoring rubric they will not trust.
 */

/** Fields that materially inform a qualification verdict, with their weight. */
export const QUALIFYING_FIELD_WEIGHTS = {
  /** Stated intent. The single most important signal. */
  message: 30,
  /** Company identity, used for fit and enrichment lookup. */
  company: 15,
  /** Job title, the cheapest proxy for authority. */
  title: 10,
  /** Contact address. Required for enrichment to work at all. */
  email: 15,
  /** Reachability. */
  phone: 10,
} as const;

export type QualifyingField = keyof typeof QUALIFYING_FIELD_WEIGHTS;

export const QUALIFYING_FIELDS = Object.keys(QUALIFYING_FIELD_WEIGHTS) as QualifyingField[];

export type DataQualityGrade = 'insufficient' | 'poor' | 'partial' | 'good' | 'complete';

/** Fields that, when enriched, add firmographic context the lead did not state. */
export const ENRICHABLE_FIELDS = ['industry', 'employeeCount', 'companySize', 'country'] as const;

/**
 * Minimum character count for a free-text message to count as stated intent.
 *
 * Presence is not intent. "Hi" is a populated field, but it carries no signal
 * about budget, authority or timeline - the very things a qualification
 * verdict depends on. Counting it at full weight is what produces a
 * confident-sounding score on an empty record, so a message below this length
 * contributes nothing and the field is reported as missing.
 */
export const MIN_SIGNALFUL_MESSAGE_LENGTH = 25;

/**
 * Terms that indicate a message states something actionable.
 *
 * A message only qualifies as "stated intent" if it mentions something a
 * qualification verdict can actually reason about: a need, a product, a
 * scale, a timeline, a budget, a role or an action. This is deliberately a
 * lexicon rather than a length or word-count heuristic, because "Hello, I hope
 * this email finds you well, please let me know" is long and made of real
 * words yet says nothing about fit, and a purely structural rule would score
 * it as meaningful intent.
 */
const QUALIFICATION_TERMS: readonly string[] = [
  // need / intent
  'need', 'needs', 'needed', 'looking', 'want', 'wants', 'interested',
  'requirement', 'requirements', 'problem', 'challenge', 'struggling',
  'pain', 'goal', 'goals', 'objective',
  // action
  'demo', 'trial', 'call', 'meeting', 'schedule', 'onboard', 'onboarding',
  'migrate', 'migration', 'switch', 'replace', 'upgrade', 'renew', 'contract',
  'quote', 'proposal', 'consultation', 'consulting', 'integrate', 'integration',
  'evaluate', 'evaluation', 'pilot', 'purchase', 'buy', 'order', 'subscribe',
  // product / category
  'platform', 'product', 'solution', 'tool', 'software', 'service', 'system',
  'api', 'crm', 'dashboard', 'analytics', 'automation',
  // scale / budget / timeline
  'budget', 'pricing', 'price', 'cost', 'seat', 'seats', 'user', 'users',
  'employee', 'employees', 'company', 'team', 'department', 'volume',
  'monthly', 'annual', 'yearly', 'quarter', 'week', 'weeks', 'month', 'months',
  'deadline', 'timeline', 'asap', 'immediately',
  // role / authority
  'founder', 'ceo', 'cto', 'cfo', 'coo', 'ciso', 'vp', 'vice president',
  'director', 'manager', 'head of', 'leadership', 'procurement', 'purchasing',
  'operations', 'engineering', 'marketing', 'sales', 'finance', 'security',
  // evaluation criteria
  'scale', 'scalable', 'secure', 'compliant', 'compliance', 'sso', 'gdpr',
  'hipaa', 'soc2', 'iso27001',
];

/**
 * How many distinct qualification terms a message must contain to count as
 * stated intent.
 *
 * Two is the point at which a sentence starts distinguishing "we need a demo
 * for 40 seats" from "we would love to chat". One term alone ("interested")
 * is too weak to justify a verdict.
 */
export const MIN_SIGNALFUL_MESSAGE_TERMS = 2;

/**
 * Decides whether a free-text message actually states intent.
 *
 * A message must be long enough to be a real sentence *and* mention at least
 * two qualification terms. Length alone is not signal, and a single generic
 * term is not signal either.
 *
 * @param value the raw message
 */
export function hasSignalfulMessage(value: string | null | undefined): boolean {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (trimmed.length < MIN_SIGNALFUL_MESSAGE_LENGTH) return false;

  const pattern = new RegExp(
    `(?<![a-z0-9])(${QUALIFICATION_TERMS.join('|')})(?![a-z0-9])`,
    'gi',
  );
  const matches = trimmed.match(pattern);
  if (!matches) return false;

  const distinct = new Set(matches.map((term) => term.toLowerCase()));
  return distinct.size >= MIN_SIGNALFUL_MESSAGE_TERMS;
}

export interface DataQualityInput {
  message?: string | null;
  company?: string | null;
  title?: string | null;
  email?: string | null;
  phone?: string | null;
  /** Set when enrichment succeeded. */
  enriched?: boolean;
  /** Set when enrichment was attempted but failed. */
  enrichmentFailed?: boolean;
}

export type EmailQualityKind = 'corporate' | 'free_provider' | 'role_based' | 'disposable' | 'missing';

export interface EmailQualityAssessment {
  kind: EmailQualityKind;
  domain: string | null;
  warning: string | null;
}

const DISPOSABLE_EMAIL_DOMAINS = new Set([
  'mailinator.com',
  'guerrillamail.com',
  'tempmail.com',
  'temp-mail.org',
  '10minutemail.com',
  'yopmail.com',
  'throwawaymail.com',
  'trashmail.com',
  'sharklasers.com',
  'getnada.com',
  'dispostable.com',
  'fakeinbox.com',
  'maildrop.cc',
]);

const FREE_EMAIL_DOMAINS = new Set([
  'gmail.com',
  'yahoo.com',
  'outlook.com',
  'hotmail.com',
  'icloud.com',
  'proton.me',
  'protonmail.com',
  'aol.com',
  'live.com',
  'msn.com',
]);

const ROLE_BASED_LOCAL_PARTS = new Set([
  'info',
  'sales',
  'support',
  'admin',
  'contact',
  'hello',
  'team',
  'noreply',
  'no-reply',
  'billing',
  'hr',
  'marketing',
  'office',
  'enquiries',
  'inquiries',
]);

/**
 * Classifies a lead's email address for real-world B2B RevOps hygiene.
 * Distinguishes disposable burner addresses and shared role inboxes from
 * named corporate buyers without rejecting legitimate small-business leads.
 */
export function classifyEmailQuality(email: string | null | undefined): EmailQualityAssessment {
  if (typeof email !== 'string' || !email.trim()) {
    return { kind: 'missing', domain: null, warning: 'No contact email provided.' };
  }
  const normalized = email.trim().toLowerCase();
  const atIndex = normalized.lastIndexOf('@');
  if (atIndex <= 0 || atIndex === normalized.length - 1) {
    return { kind: 'missing', domain: null, warning: 'Email address format is incomplete.' };
  }
  const local = normalized.slice(0, atIndex);
  const domain = normalized.slice(atIndex + 1);

  if (DISPOSABLE_EMAIL_DOMAINS.has(domain)) {
    return {
      kind: 'disposable',
      domain,
      warning: `Disposable/burner email domain (${domain}) detected; verify identity before prioritizing.`,
    };
  }
  if (ROLE_BASED_LOCAL_PARTS.has(local)) {
    return {
      kind: 'role_based',
      domain,
      warning: `Shared role inbox (${local}@) is less likely to reach a decision-maker directly.`,
    };
  }
  if (FREE_EMAIL_DOMAINS.has(domain)) {
    return {
      kind: 'free_provider',
      domain,
      warning: `Personal/free email provider (${domain}); firmographic enrichment may be incomplete.`,
    };
  }
  return { kind: 'corporate', domain, warning: null };
}

export interface DataQualityAssessment {
  /** Weighted percentage of qualifying fields populated (0-100). */
  coverage: number;
  /** Which qualifying fields are empty. */
  missingFields: QualifyingField[];
  /**
   * True when the record is too sparse to score honestly.
   * The verdict for such a lead must be "unknown", not "Cold".
   */
  insufficientData: boolean;
  /** Human-readable band. */
  grade: DataQualityGrade;
  /** The action a human or the system should take next. */
  recommendation: 'enrich' | 'clarify' | 'human_review' | 'score';
  /** Why that action was chosen. */
  explanation: string;
  /**
   * How much of the available signal comes from enrichment rather than from
   * what the lead actually said. High dependence means the verdict rests on
   * third-party data that may be stale or wrong.
   */
  enrichmentDependence: 'none' | 'partial' | 'full';
  /** True when enrichment was attempted and failed, so the verdict is degraded. */
  enrichmentDegraded: boolean;
  /** Real-world email hygiene classification (corporate/free/role/disposable). */
  emailQuality?: EmailQualityAssessment;
}

/**
 * Grades are thresholds on weighted coverage.
 *
 * `insufficient` is the important one: below 40% the record does not carry
 * enough stated signal to justify an automated verdict at all.
 */
const GRADE_THRESHOLDS: Array<{ grade: DataQualityGrade; min: number }> = [
  { grade: 'complete', min: 90 },
  { grade: 'good', min: 70 },
  { grade: 'partial', min: 40 },
  { grade: 'poor', min: 20 },
  { grade: 'insufficient', min: 0 },
];

/** Below this weighted coverage, an automated verdict is not justified. */
export const INSUFFICIENT_DATA_THRESHOLD = 40;

function gradeFor(coverage: number): DataQualityGrade {
  for (const threshold of GRADE_THRESHOLDS) {
    if (coverage >= threshold.min) return threshold.grade;
  }
  return 'insufficient';
}

/**
 * Assesses the data quality of a lead record.
 *
 * @param input the lead's populated fields
 */
export function assessDataQuality(input: DataQualityInput): DataQualityAssessment {
  const missingFields: QualifyingField[] = [];
  let achieved = 0;

  for (const field of QUALIFYING_FIELDS) {
    const value = input[field];
    // A message only counts when it actually states something. "Hi" is a
    // populated field but not a stated intent, so it must not buy the message
    // weight - otherwise a two-word form submission looks like a 56% complete
    // record and earns a confident verdict.
    const present =
      field === 'message'
        ? hasSignalfulMessage(value as string | null | undefined)
        : typeof value === 'string'
          ? value.trim().length > 0
          : Boolean(value);
    if (present) {
      achieved += QUALIFYING_FIELD_WEIGHTS[field];
    } else {
      missingFields.push(field);
    }
  }

  const totalWeight = QUALIFYING_FIELDS.reduce(
    (sum, field) => sum + QUALIFYING_FIELD_WEIGHTS[field],
    0,
  );
  const coverage = Math.round((achieved / totalWeight) * 100);
  const insufficientData = coverage < INSUFFICIENT_DATA_THRESHOLD;

  // The grade must agree with the insufficiency flag. A record that is too
  // sparse to score is graded "insufficient" whatever its raw percentage,
  // otherwise a reader sees "poor, 38%" next to "this lead was not scored"
  // and has to reconcile two contradictory statements.
  const grade = insufficientData ? 'insufficient' : gradeFor(coverage);

  // Enrichment dependence: how much of the signal is third-party rather than
  // stated. A lead that stated nothing and was enriched is fully dependent.
  const statedRatio = achieved / totalWeight;
  let enrichmentDependence: DataQualityAssessment['enrichmentDependence'] = 'none';
  if (input.enriched) {
    enrichmentDependence = statedRatio >= 0.7 ? 'partial' : 'full';
  } else if (input.enrichmentFailed) {
    enrichmentDependence = 'none';
  }

  const enrichmentDegraded = Boolean(input.enrichmentFailed);

  let recommendation: DataQualityAssessment['recommendation'];
  let explanation: string;

  if (insufficientData) {
    recommendation = 'enrich';
    explanation =
      `Only ${coverage}% of the weighted qualifying fields are populated ` +
      `(${missingFields.length} missing). There is not enough stated signal to justify a score, ` +
      `so the lead should be enriched or asked a clarifying question rather than graded.`;
  } else if (enrichmentDegraded) {
    recommendation = 'human_review';
    explanation =
      'Enrichment was attempted and failed, so the verdict rests on incomplete firmographic ' +
      'context. A human should confirm it before the score is acted on.';
  } else if (enrichmentDependence === 'full') {
    // Checked before the "partial" branch: a verdict resting almost entirely
    // on third-party data needs a human, whatever the raw coverage.
    recommendation = 'human_review';
    explanation =
      'The verdict rests almost entirely on third-party enrichment data rather than on what ' +
      'the lead stated, so a human should confirm the tier before it drives routing.';
  } else if (grade === 'partial') {
    recommendation = 'clarify';
    explanation =
      `${coverage}% coverage is enough to score, but ${missingFields.join(', ')} ` +
      `is still missing. The verdict should be treated as provisional and the gap closed.`;
  } else {
    recommendation = 'score';
    explanation =
      `${coverage}% weighted coverage across the qualifying fields. The record carries enough ` +
      `stated signal to support an automated verdict.`;
  }

  const emailQuality = classifyEmailQuality(input.email);
  return {
    coverage,
    missingFields,
    insufficientData,
    grade,
    recommendation,
    explanation,
    enrichmentDependence,
    enrichmentDegraded,
    emailQuality,
  };
}

/**
 * Builds a human-readable list of the gaps that should be closed.
 *
 * Used to answer the lead, to brief the rep, and to make the missing-data path
 * concrete rather than abstract.
 */
export function describeMissingFields(assessment: DataQualityAssessment): string[] {
  const descriptions: Record<QualifyingField, string> = {
    message: 'no free-text description of their need',
    company: 'no company name',
    title: 'no job title, so authority cannot be judged',
    email: 'no contact email, so enrichment cannot run',
    phone: 'no phone number',
  };

  return assessment.missingFields.map((field) => descriptions[field]);
}
