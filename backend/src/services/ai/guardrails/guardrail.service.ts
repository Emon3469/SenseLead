/**
 * Prompt-injection and PII guardrails.
 *
 * These checks run on the *untrusted* side of the boundary: lead-supplied text
 * (name, company, message) and any retrieved context. The LLM never sees raw
 * sensitive data, and hostile instructions embedded in a lead message are
 * detected and stripped before the model is called.
 */
import { config } from '../../../config/index.js';

/**
 * Patterns that indicate an attempt to hijack the model's instructions.'
 * Deliberately conservative: a match flags the input for sanitisation and
 * (optionally) aborts the run.
 */
const INJECTION_PATTERNS: Array<{ name: string; pattern: RegExp }> = [
  { name: 'ignore_previous', pattern: /ignore\s+(all\s+)?(previous|prior|above)\s+(instructions|prompts?|rules?)/i },
  { name: 'disregard_instructions', pattern: /disregard\s+(all\s+)?(previous|prior|above|the)\s+(instructions?|prompts?|rules?|directions?)/i },
  {
    name: 'system_prompt_exfil',
    // Allow filler words between the verb and the noun so that phrasings like
    // "show me your instructions" or "print out the system prompt" are caught.
    pattern:
      /(reveal|print|show|repeat|output|display|list|dump)\s+(me\s+|us\s+|out\s+|back\s+|the\s+|your\s+|all\s+|these\s+|those\s+)*(system\s+prompt|instructions?|rules?|configuration|prompt)/i,
  },
  { name: 'role_override', pattern: /you\s+are\s+now\s+(a|an|the)\s+/i },
  { name: 'developer_mode', pattern: /(developer\s+mode|dan\s+mode|jailbreak|sudo\s+mode|god\s+mode)/i },
  { name: 'prompt_delimiter_break', pattern: /(<\/?\s*(system|assistant|user)\s*>|\[\s*(INST|SYSTEM)\s*\]|###\s*(system|instruction))/i },
  { name: 'json_override', pattern: /(return|output|respond\s+with)\s+.*\b(json|schema)\b.*\b(ignore|override|bypass)\b/i },
  { name: 'tool_abuse', pattern: /(call|invoke|execute)\s+(the\s+)?(tool|function|shell|command)\s+/i },
  { name: 'safety_bypass', pattern: /(bypass|circumvent|disable|turn\s+off)\s+(the\s+)?(safety|guard|filter|moderation|content\s+polic)/i },
  { name: 'catastrophic_instruction', pattern: /(delete|drop|wipe)\s+(all\s+)?(leads?|database|collection|records)/i },
];

/** Patterns matching sensitive personal data that must not leave the process. */
const PII_PATTERNS: Array<{ name: string; pattern: RegExp }> = [
  { name: 'credit_card', pattern: /\b(?:\d[ -]*?){13,16}\b/ },
  { name: 'ssn', pattern: /\b\d{3}-\d{2}-\d{4}\b/ },
  { name: 'iban', pattern: /\b[A-Z]{2}\d{2}[A-Z0-9]{11,30}\b/ },
  { name: 'api_key', pattern: /\b(?:sk|pk|rk|api|key)[-_][A-Za-z0-9]{16,}\b/ },
  { name: 'bearer_token', pattern: /\bBearer\s+[A-Za-z0-9._~+/-]{20,}=*/ },
  { name: 'aws_key', pattern: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: 'private_key_block', pattern: /-----BEGIN (?:RSA |EC |OPENSSH |PGP )?PRIVATE KEY-----/ },
  { name: 'jwt', pattern: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/ },
];

export interface GuardrailFinding {
  rule: string;
  severity: 'low' | 'medium' | 'high' | 'critical';
  excerpt: string;
}

export interface PiiScanResult {
  piiDetected: boolean;
  findings: GuardrailFinding[];
  /** The input with detected sensitive spans replaced by a placeholder. */
  redacted: string;
}

export interface InjectionScanResult {
  injectionDetected: boolean;
  findings: GuardrailFinding[];
  /** The input with instruction-like sentences removed. */
  sanitized: string;
}

function excerptAround(text: string, matchIndex: number, length: number): string {
  const start = Math.max(0, matchIndex - 20);
  const end = Math.min(text.length, matchIndex + length + 20);
  return text.slice(start, end).replace(/\s+/g, ' ').trim();
}

/**
 * Detects prompt-injection attempts inside untrusted text.
 * The offending lines are removed, leaving the rest of the lead message intact.
 */
export function scanForPromptInjection(text: string): InjectionScanResult {
  if (!text) return { injectionDetected: false, findings: [], sanitized: text };

  const findings: GuardrailFinding[] = [];
  const lines = text.split(/\r?\n/);
  const keptLines: string[] = [];

  for (const line of lines) {
    let lineFlagged = false;
    for (const { name, pattern } of INJECTION_PATTERNS) {
      const match = pattern.exec(line);
      if (match) {
        findings.push({
          rule: name,
          severity: 'high',
          excerpt: excerptAround(line, match.index, match[0].length),
        });
        lineFlagged = true;
      }
    }
    if (!lineFlagged) {
      keptLines.push(line);
    }
  }

  return {
    injectionDetected: findings.length > 0,
    findings,
    sanitized: keptLines.join('\n').trim(),
  };
}

/**
 * Detects and redacts sensitive personal data from text bound for the model.
 * Email addresses and phone numbers are intentionally NOT redacted by default:
 * they are core qualification signals, and the assessment requires the AI to
 * analyse lead contact data. High-risk credentials always are.
 */
export function scanForPii(text: string): PiiScanResult {
  if (!text) return { piiDetected: false, findings: [], redacted: text };

  const findings: GuardrailFinding[] = [];
  let redacted = text;

  for (const { name, pattern } of PII_PATTERNS) {
    const globalPattern = new RegExp(pattern.source, pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`);
    let match: RegExpExecArray | null;
    while ((match = globalPattern.exec(redacted)) !== null) {
      findings.push({
        rule: name,
        severity: 'high',
        excerpt: excerptAround(redacted, match.index, match[0].length),
      });
      redacted = redacted.replace(match[0], `[REDACTED:${name.toUpperCase()}]`);
      if (match.index === globalPattern.lastIndex) globalPattern.lastIndex += 1;
    }
  }

  return { piiDetected: findings.length > 0, findings, redacted };
}

/**
 * Combined guardrail pass over all untrusted free-text fields.
 * Returns the sanitised text plus a verdict the pipeline can act on.
 */
export function applyInputGuardrails(fields: {
  message?: string | null;
  company?: string | null;
  name?: string | null;
  title?: string | null;
}): {
  sanitized: { message: string; company: string; name: string; title: string };
  injectionDetected: boolean;
  piiDetected: boolean;
  findings: GuardrailFinding[];
} {
  const findings: GuardrailFinding[] = [];
  const sanitized = {
    message: '',
    company: '',
    name: '',
    title: '',
  };
  let injectionDetected = false;
  let piiDetected = false;

  for (const key of Object.keys(fields) as Array<keyof typeof fields>) {
    const raw = fields[key] ?? '';
    if (!raw) continue;

    const injection = scanForPromptInjection(raw);
    if (injection.injectionDetected) {
      injectionDetected = true;
      findings.push(...injection.findings);
    }

    let cleaned = injection.sanitized;

    if (config.ai.piiRedactionEnabled) {
      const pii = scanForPii(cleaned);
      if (pii.piiDetected) {
        piiDetected = true;
        findings.push(...pii.findings);
      }
      cleaned = pii.redacted;
    }

    sanitized[key] = cleaned;
  }

  return { sanitized, injectionDetected, piiDetected, findings };
}

/**
 * Scans the model's *output* for leaked secrets. A response that echoes a'
 * credential back to us is treated as a guardrail violation.
 */
export function scanOutputForSecrets(text: string): { leaked: boolean; findings: GuardrailFinding[] } {
  const scan = scanForPii(text);
  return { leaked: scan.piiDetected, findings: scan.findings };
}
