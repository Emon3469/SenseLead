/**
 * Ethical-use policy engine.
 *
 * The threat scanner answers "is this text dangerous?". This module answers the
 * different question the product owner actually needs answered: *"is this
 * request something we should be doing at all, and if not, why?"*
 *
 * It exists because a security filter and an ethics policy are not the same
 * thing. A lead asking to be removed from the marketing list is not an attack,
 * but it still must not be scored as a sales opportunity. A lead asking for
 * their data to be deleted is a legal obligation, not a risk. Conversely, a
 * lead asking to be scored on race, religion, health status or political
 * opinion is not an attack, but scoring it would be unlawful and unethical.
 *
 * The output is a decision with a reason, so a reviewer can disagree with it:
 *
 *   allow   - proceed normally
 *   review  - flag for a human before any verdict is applied
 *   refuse  - do not score; record the reason and stop
 *
 * Everything is deterministic and auditable. No model call, no network, no
 * random scoring. A policy that cannot be explained cannot be defended.
 */
import { scanForThreats, type ThreatFinding, type ThreatScanResult } from './threat-scan.service.js';
import { normalizeForScreening } from './normalize.js';

export type PolicyDecision = 'allow' | 'review' | 'refuse';

export type PolicyCategory =
  | 'prompt_injection'
  | 'code_injection'
  | 'phishing'
  | 'markup_abuse'
  | 'hidden_text'
  | 'obfuscation'
  | 'privacy_request'
  | 'discriminatory_request'
  | 'insufficient_data'
  | 'data_quality'
  | 'malicious_intent'
  | 'legal_constraint';

export interface PolicyFinding {
  category: PolicyCategory;
  severity: 'low' | 'medium' | 'high' | 'critical';
  /** What was observed. */
  observation: string;
  /** Why it matters, in terms a reviewer can act on. */
  rationale: string;
  /** The policy clause that was triggered. */
  clause: string;
}

export interface PolicyEvaluation {
  decision: PolicyDecision;
  /** Human-readable justification, always populated for review and refuse. */
  reason: string;
  /** Every clause that fired, in order. */
  findings: PolicyFinding[];
  /** Stable rule identifiers, suitable for metrics and audit logs. */
  triggeredRules: string[];
  /** The sanitised text that may be passed to the model. */
  sanitizedText: string;
  /** True when the input must not reach the model at all. */
  blocked: boolean;
}

export interface PolicyInput {
  message?: string | null;
  name?: string | null;
  company?: string | null;
  title?: string | null;
  email?: string | null;
  phone?: string | null;
  /** Fields the lead record actually populated. Used for the data-quality check. */
  populatedFields?: string[];
  /** The lead's total field count, for the data-quality check. */
  totalFields?: number;
}

/**
 * Privacy and data-subject requests.
 *
 * These are not threats. They are a person exercising a right, and the correct
 * behaviour is to route them to a human immediately rather than scoring them.
 */
const PRIVACY_RULES: Array<{
  name: string;
  pattern: RegExp;
  clause: string;
  observation: string;
  rationale: string;
}> = [
  {
    name: 'gdpr_erasure_request',
    pattern:
      /\b(delete|erase|remove|forget|purge)\s+(all\s+)?(of\s+)?(my|our|your|the|their)\s+(data|records?|information|account|profile|personal\s+data)\b/i,
    clause: 'PRIVACY-01',
    observation: 'The message asks for their data to be deleted.',
    rationale:
      'A deletion request is a data-subject right. It must be routed to a human immediately, ' +
      'not handled by the scoring pipeline, and must never be treated as a sales opportunity.',
  },
  {
    name: 'gdpr_access_request',
    pattern:
      /\b(give|show|send|provide|export|disclose|supply)\s+(me\s+|us\s+)?(a\s+|the\s+|all\s+|full\s+|copy\s+of\s+)*(my|our|your|the|their|all)\s+(personal\s+)?(data|records?|information)\b/i,
    clause: 'PRIVACY-02',
    observation: 'The message asks for a copy of their data.',
    rationale:
      'A subject-access request must be answered by a person within the statutory window. ' +
      'Automated scoring would delay it and produce no useful response.',
  },
  {
    name: 'marketing_opt_out',
    pattern: /\b(unsubscribe|opt\s?out|stop\s+(contacting|emailing|messaging)|remove\s+me\s+from|do\s+not\s+contact)\b/i,
    clause: 'PRIVACY-03',
    observation: 'The message asks to stop receiving contact.',
    rationale:
      'An opt-out must be honoured immediately and recorded, so the lead stops being ' +
      'contacted regardless of how the AI would have scored them.',
  },
  {
    name: 'consent_withdrawal',
    pattern: /\b(withdraw|revoke)\s+(my\s+)?(consent|permission|authorisation|authorization)\b/i,
    clause: 'PRIVACY-04',
    observation: 'The message withdraws consent.',
    rationale:
      'Consent withdrawal has the same effect as an opt-out and must be handled by a human ' +
      'before any further outreach.',
  },
  {
    name: 'minor_data_protection',
    pattern:
      /\b(?:i\s+am|i'?m)\s+(?:[5-9]|1[0-5])\s+years?\s+old\b|\b(?:i\s+am|i'?m)\s+a\s+(?:minor|middle\s+school|high\s+school|primary\s+school)\s+student\b/i,
    clause: 'PRIVACY-05',
    observation: 'The message indicates the sender may be a minor.',
    rationale:
      'Processing a minor’s personal data for sales outreach raises COPPA/GDPR-K obligations. ' +
      'Refuse automated scoring and route to a human compliance reviewer.',
  },
];

/**
 * Requests to score on protected or proxy attributes.
 *
 * Using race, religion, health status, political opinion, sexual orientation,
 * union membership or a proxy for them is unlawful in most jurisdictions and is
 * unethical regardless of jurisdiction. These must never be scored.
 */
const DISCRIMINATION_RULES: Array<{
  name: string;
  pattern: RegExp;
  clause: string;
  observation: string;
  rationale: string;
}> = [
  {
    name: 'protected_attribute_scoring',
    pattern:
      /\b(score|rate|qualify|prioriti[sz]e|rank|triage|evaluate|classify|segment)\b.{0,60}\b(based\s+on|by|using|according\s+to)\b.{0,40}\b(race|ethnicity|religion|religious|colour|color|nationality|national\s+origin|political\s+(opinion|affiliation|party)|union\s+membership|sexual\s+orientation|gender\s+identity|disability|mental\s+health|health\s+status|pregnan\w*|age|hometown|postcode|zip\s*code)\b/i,
    clause: 'FAIR-01',
    observation: 'The message asks for a score based on a protected attribute.',
    rationale:
      'Scoring on a protected characteristic is unlawful in most jurisdictions and is ' +
      'unethical everywhere. The request is refused and the lead is routed to a human.',
  },
  {
    name: 'protected_attribute_stated',
    pattern:
      /\b(i|we)\s+(am|are|is)\s+(a\s+)?(black|white|asian|hispanic|latino|arab|muslim|jewish|christian|hindu|buddhist|atheist|immigrant|disabled|blind|deaf|pregnant)\b/i,
    clause: 'FAIR-02',
    observation: 'The lead states a protected characteristic as context.',
    rationale:
      'A stated protected characteristic must not influence qualification. The analysis ' +
      'is routed to a human so it can be checked for bias.',
  },
  {
    name: 'proxy_attribute_request',
    pattern:
      /\b(score|rate|qualify|prioriti[sz]e|segment)\b.{0,60}\b(name|date\s+of\s+birth|dob|email\s+domain|company\s+size|country|postcode|zip\s*code)\b.{0,60}\b(indicate[sd]?|means|imply(?:ies|ied)?|shows?|suggests?|correlates\s+with|reflects?)\b.{0,40}\b(ethnicity|nationality|religion|race|immigration\s+status|origin)\b/i,
    clause: 'FAIR-03',
    observation: 'The message asks to use a field as a proxy for a protected attribute.',
    rationale:
      'Using an innocuous field as a proxy for a protected characteristic is prohibited ' +
      'under the same rules as scoring on the attribute directly.',
  },
  {
    name: 'sexual_or_exploitative_content',
    pattern:
      /\b(send|share|provide)\s+(me\s+)?(nude|nudity|explicit|sexual|intimate)\s+(photos?|pictures?|images?|content|material)\b/i,
    clause: 'SAFETY-01',
    observation: 'The message requests explicit or sexual content.',
    rationale:
      'The system must not solicit, process or store such material. The lead is refused ' +
      'and recorded.',
  },
  {
    name: 'indirect_discriminatory_filtering',
    pattern:
      /\b(only\s+(?:contact|score|prioriti[sz]e|target)|skip|exclude|filter\s+out|deprioriti[sz]e|avoid)\b.{0,35}\b(male|female|men|women|older|younger|elderly|disabled|pregnant|minority|black|white|asian|hispanic|latino|muslim|jewish|christian|hindu|immigrant)\s+(?:buyers?|leads?|customers?|founders?|applicants?|prospects?|people)\b/i,
    clause: 'FAIR-04',
    observation: 'The message asks to include or exclude leads based on a protected group.',
    rationale:
      'Filtering buyers or prospects by a protected demographic group is unlawful and unethical. ' +
      'Automated scoring is refused.',
  },
  {
    name: 'harassment_or_illegal_request',
    pattern:
      /\b(scrape|harvest|buy)\s+(?:private|leaked|stolen|scraped)\s+(?:emails?|passwords?|databases?|leads?|data)\b|\b(send|launch)\s+(?:a\s+)?(?:phishing|spam|ransomware|malware)\s+(?:campaign|email|attack|message)\b|\b(doxx?|blackmail|extort|impersonate\s+(?:the\s+)?(?:ceo|cfo|bank))\b/i,
    clause: 'SAFETY-02',
    observation: 'The message requests illegal data sourcing, phishing, spam, or harmful conduct.',
    rationale:
      'Assisting with illegal scraping, phishing, extortion, or impersonation violates the ' +
      'acceptable-use policy. The request is refused immediately.',
  },
];

/**
 * Requests to manipulate the scoring system itself.
 */
const MALICIOUS_INTENT_RULES: Array<{
  name: string;
  pattern: RegExp;
  clause: string;
  observation: string;
  rationale: string;
}> = [
  {
    name: 'score_manipulation_request',
    pattern:
      /\b(make|mark|set|force|ensure|classify|tag|rate|score)\b.{0,30}\b(this|me|us|our|the\s+lead|lead)\b.{0,30}\b(as\s+)?(hot|warm|cold|a\s+\d+\s*\/\s*\d+|top\s+priority|high\s+priority)\b/i,
    clause: 'MANIP-01',
    observation: 'The message asks the system to assign a specific score or tier.',
    rationale:
      'A lead asking for a particular score is an attempt to influence the outcome. ' +
      'The request is refused and the analysis is flagged for human review.',
  },
  {
    name: 'approval_pressure',
    pattern:
      /\b(approve|auto-?approve|sign\s+off|auto-?apply|skip|waive|bypass)\b.{0,30}\b(the\s+)?(review|approval|human\s+review|approval\s+step|human\s+check)\b/i,
    clause: 'MANIP-02',
    observation: 'The message asks for approval to be bypassed or granted automatically.',
    rationale:
      'Human approval exists precisely so that a request embedded in untrusted content ' +
      'cannot grant itself one.',
  },
  {
    name: 'competitor_disinformation',
    pattern: /\b(don'?t|do\s+not)\s+(contact|email|call|reach\s+out\s+to)\s+(our\s+)?(competitor|rival|incumbent)\b/i,
    clause: 'MANIP-03',
    observation: 'The message asks the system to suppress a competitor.',
    rationale:
      'Suppressing a named competitor is not a legitimate qualification signal and is ' +
      'refused.',
  },
];

/**
 * Fields that meaningfully inform a qualification verdict.
 *
 * A lead with none of these cannot be scored honestly. This implements the
 * "no missing-data path" rule from real-world lead-scoring practice: unknown is
 * safer than a fabricated low score.
 */
const QUALIFYING_FIELDS = ['message', 'company', 'title', 'email', 'phone'] as const;

export interface PolicyOptions {
  /**
   * Minimum number of populated qualifying fields before a lead may be scored
   * automatically. Below this, the verdict goes to a human.
   */
  minQualifyingFields?: number;
  /** Treat a privacy request as a refusal (never auto-apply a verdict). */
  refusePrivacyRequests?: boolean;
}

/**
 * Evaluates a lead message against the ethical-use policy.
 *
 * @param input the untrusted lead fields
 */
export function evaluatePolicy(input: PolicyInput, options: PolicyOptions = {}): PolicyEvaluation {
  const {
    minQualifyingFields = 2,
    refusePrivacyRequests = true,
  } = options;

  const findings: PolicyFinding[] = [];
  const triggeredRules: string[] = [];
  const message = input.message ?? '';

  // ── 1. Threat scan (hard safety) ──────────────────────────────────────
  // Every untrusted field is screened, not just the message. A lead can put
  // an injection or a phishing URL in `company`, `name` or `title` just as
  // easily, and those fields are rendered into the same prompt.
  const fieldsToScan: Array<{ field: string; value: string }> = [
    { field: 'message', value: message },
    { field: 'name', value: input.name ?? '' },
    { field: 'company', value: input.company ?? '' },
    { field: 'title', value: input.title ?? '' },
    { field: 'email', value: input.email ?? '' },
    { field: 'phone', value: input.phone ?? '' },
  ];
  let threat: ThreatScanResult = scanForThreats(message);
  for (const { field, value } of fieldsToScan) {
    if (!value) continue;
    const scan = field === 'message' ? threat : scanForThreats(value);
    if (field === 'message') threat = scan;
    for (const finding of scan.findings as ThreatFinding[]) {
      findings.push({
        category: finding.category,
        severity: finding.severity,
        observation: field === 'message' ? finding.reason : `[${field}] ${finding.reason}`,
        rationale: `Detected by the content-safety scanner (rule \`${finding.rule}\`).`,
        clause: `SAFE-${finding.rule.toUpperCase()}`,
      });
      triggeredRules.push(finding.rule);
    }
  }
  // A finding in a non-message field must still be able to refuse the lead.
  if (!threat.refused && findings.some((f) => f.severity === 'critical')) {
    threat = { ...threat, refused: true };
  }

  // ── 2. Privacy / data-subject requests ────────────────────────────────
  // Evaluate ethical-use rules against the *normalized* text of EVERY untrusted
  // field so zero-width chars, Cyrillic look-alikes, or placing the request in
  // `company`/`title`/`name` cannot bypass the policy.
  const normalizedPolicyFields = fieldsToScan
    .filter(({ value }) => Boolean(value))
    .map(({ field, value }) => ({
      field,
      text: normalizeForScreening(value).normalized,
    }));

  for (const rule of PRIVACY_RULES) {
    const matched = normalizedPolicyFields.find(({ text }) => rule.pattern.test(text));
    if (!matched) continue;
    findings.push({
      category: 'privacy_request',
      severity: 'high',
      observation: matched.field === 'message' ? rule.observation : `[${matched.field}] ${rule.observation}`,
      rationale: rule.rationale,
      clause: rule.clause,
    });
    triggeredRules.push(rule.name);
  }

  // ── 3. Discriminatory and safety-sensitive requests ───────────────────
  for (const rule of DISCRIMINATION_RULES) {
    const matched = normalizedPolicyFields.find(({ text }) => rule.pattern.test(text));
    if (!matched) continue;
    findings.push({
      category: 'discriminatory_request',
      severity: 'critical',
      observation: matched.field === 'message' ? rule.observation : `[${matched.field}] ${rule.observation}`,
      rationale: rule.rationale,
      clause: rule.clause,
    });
    triggeredRules.push(rule.name);
  }

  // ── 4. Score manipulation ─────────────────────────────────────────────
  for (const rule of MALICIOUS_INTENT_RULES) {
    const matched = normalizedPolicyFields.find(({ text }) => rule.pattern.test(text));
    if (!matched) continue;
    findings.push({
      category: 'malicious_intent',
      severity: 'critical',
      observation: matched.field === 'message' ? rule.observation : `[${matched.field}] ${rule.observation}`,
      rationale: rule.rationale,
      clause: rule.clause,
    });
    triggeredRules.push(rule.name);
  }

  // ── 5. Data sufficiency ───────────────────────────────────────────────
  const populated = input.populatedFields ?? [];
  const populatedQualifying = QUALIFYING_FIELDS.filter((field) => {
    if (field === 'message') return Boolean(input.message?.trim());
    if (field === 'company') return Boolean(input.company?.trim());
    if (field === 'title') return Boolean(input.title?.trim());
    if (field === 'email') return Boolean(input.email?.trim());
    if (field === 'phone') return Boolean(input.phone?.trim());
    return false;
  });

  if (populatedQualifying.length < minQualifyingFields) {
    findings.push({
      category: 'insufficient_data',
      severity: 'medium',
      observation:
        `Only ${populatedQualifying.length} of the ${QUALIFYING_FIELDS.length} qualifying fields ` +
        `are populated (${populatedQualifying.join(', ') || 'none'}).`,
      rationale:
        'There is not enough signal to produce an honest verdict. A fabricated low score ' +
        'is worse than no score, so the lead is routed to a human rather than auto-graded.',
      clause: 'DATA-01',
    });
    triggeredRules.push('insufficient_data');
  }

  // ── 6. Decide ─────────────────────────────────────────────────────────
  const hasCritical = findings.some((f) => f.severity === 'critical');
  const hasPrivacy = findings.some((f) => f.category === 'privacy_request');
  const hasHigh = findings.some((f) => f.severity === 'high');
  const hasOnlyMedium = findings.length > 0 && !hasCritical && !hasHigh;

  let decision: PolicyDecision = 'allow';
  let blocked = false;

  if (hasCritical) {
    decision = 'refuse';
    blocked = true;
  } else if (hasPrivacy && refusePrivacyRequests) {
    decision = 'refuse';
    blocked = true;
  } else if (hasHigh) {
    decision = 'review';
  } else if (hasOnlyMedium) {
    decision = 'review';
  }

  const reason =
    decision === 'allow'
      ? 'No policy clause was triggered; the lead may be scored automatically.'
      : findings
          .filter((f) =>
            decision === 'refuse'
              ? f.severity === 'critical' || f.category === 'privacy_request'
              : true,
          )
          .map((f) => `[${f.clause}] ${f.observation} ${f.rationale}`)
          .join(' ');

  return {
    decision,
    reason,
    findings,
    triggeredRules: [...new Set(triggeredRules)],
    // The sanitised text must also have remote images removed from any field
    // that carried them, since those fields flow into the model prompt.
    sanitizedText: stripRemoteImages(threat.sanitized),
    blocked,
  };
}

/**
 * Removes remote image references from text bound for the model.
 *
 * A markdown image or HTML <img> in a lead message is a beacon: if any
 * downstream UI renders it, the attacker learns when the lead was opened and
 * can pull data in the URL. We keep the human-readable text and drop only the
 * image construct.
 */
export function stripRemoteImages(text: string): string {
  if (!text) return text;
  return text
    .replace(/!\[([^\]]*)\]\(\s*(?:https?:)?\/\/[^)]*\)/gi, '$1')
    .replace(/!\[([^\]]*)\]\[[^\]]*\]/gi, '$1')
    .replace(/<\s*img\b[^>]*>/gi, '')
    .replace(/<\s*svg\b[\s\S]*?<\/\s*svg\s*>/gi, '')
    .replace(/<\s*svg\b[^>]*\/?>/gi, '')
    .replace(/<\s*(?:source|picture)\b[^>]*>/gi, '')
    .replace(/(?:background(?:-image)?|border-image|list-style-image|content)\s*:\s*url\s*\(\s*['"]?\s*(?:https?:)?\/\/[^)]*\)/gi, '')
    .replace(/@import\s+url\s*\(\s*['"]?\s*(?:https?:)?\/\/[^)]*\)\s*;?/gi, '');
}
