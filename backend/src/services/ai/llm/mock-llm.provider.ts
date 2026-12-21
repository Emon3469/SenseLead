/**
 * Deterministic mock LLM provider.
 *
 * Produces a plausible, fully-structured analysis without any network call or
 * API key. This is what makes the demo reproducible and the test-suite
 * hermetic. The classification logic is intentionally simple and transparent:
 * it looks at message length, intent keywords, budget/urgency signals, company
 * size and the ICP knowledge base, then applies the same guardrails and HITL
 * policy as a real provider would.
 */
import {
  LlmCallError,
  type LlmCompletionRequest,
  type LlmCompletionResult,
  type LlmProvider,
} from './llm-provider.js';
import {
  parseLeadAnalysis,
  type LeadAnalysis,
} from '../schemas/lead-analysis.schema.js';
import { tokenize } from '../rag/retriever.js';

const HOT_KEYWORDS = [
  'urgent', 'asap', 'immediately', 'budget', 'budgeted', 'ready to buy', 'contract',
  'deadline', 'this quarter', 'this month', 'migration', 'enterprise', 'annual contract',
  'signed', 'approved', 'purchase order', 'procurement', 'q3', 'q4', 'rollout',
];
const WARM_KEYWORDS = [
  'interested', 'evaluating', 'demo', 'trial', 'pricing', 'quote', 'comparison',
  'looking into', 'planning', 'next quarter', 'team', 'workflow', 'integration',
];
const COLD_KEYWORDS = [
  'just asking', 'curious', 'general question', 'newsletter', 'unsubscribe',
  'webinar', 'blog post', 'student', 'research', 'just learning', 'not sure',
  'no budget', 'no timeline', 'early stages',
];

const SENIOR_TITLES = ['founder', 'ceo', 'cto', 'coo', 'cfo', 'vp', 'vice president', 'head of', 'director', 'chief'];
const MID_TITLES = ['manager', 'lead', 'senior', 'staff', 'principal'];

export class MockLlmProvider implements LlmProvider {
  readonly name = 'mock';
  readonly offline = true;
  readonly model = 'mock-scorer-v1';

  constructor(
    private readonly options: {
      failRate?: number;
      latencyMs?: number;
      random?: () => number;
    } = {},
  ) {}

  async complete(request: LlmCompletionRequest): Promise<LlmCompletionResult> {
    const startedAt = Date.now();
    const random = this.options.random ?? Math.random;

    if (this.options.failRate && random() < this.options.failRate) {
      throw new LlmCallError('Simulated provider failure', true, 503);
    }

    if (this.options.latencyMs) {
      await new Promise((resolve) => setTimeout(resolve, this.options.latencyMs));
    }

    const analysis = this.analyze(request.user);
    const rawText = JSON.stringify(analysis);

    return {
      analysis,
      rawText,
      usage: {
        promptTokens: Math.ceil(request.user.length / 4),
        completionTokens: Math.ceil(rawText.length / 4),
        totalTokens: Math.ceil((request.user.length + rawText.length) / 4),
      },
      latencyMs: Date.now() - startedAt,
      model: this.model,
      provider: this.name,
    };
  }

  /**
   * Classifies a lead from the rendered prompt. The prompt embeds the lead
   * fields as `key: value` lines, which the parser below reads back.
   */
  private analyze(prompt: string): LeadAnalysis {
    const fields = parsePromptFields(prompt);
    const message = (fields.message ?? '').toLowerCase();
    const title = (fields.title ?? '').toLowerCase();
    const companySize = (fields.companySize ?? '').toLowerCase();
    const industry = (fields.industry ?? '').toLowerCase();
    const context = (fields.context ?? '').toLowerCase();

    let score = 0.35;
    const reasons: string[] = [];

    const hotHits = HOT_KEYWORDS.filter((keyword) => message.includes(keyword));
    const warmHits = WARM_KEYWORDS.filter((keyword) => message.includes(keyword));
    const coldHits = COLD_KEYWORDS.filter((keyword) => message.includes(keyword));

    if (hotHits.length > 0) {
      score += Math.min(0.4, hotHits.length * 0.15);
      reasons.push(`High-intent language detected: ${hotHits.slice(0, 3).join(', ')}.`);
    }
    if (warmHits.length > 0) {
      score += Math.min(0.2, warmHits.length * 0.08);
      reasons.push(`Active evaluation signals: ${warmHits.slice(0, 3).join(', ')}.`);
    }
    if (coldHits.length > 0) {
      score -= Math.min(0.35, coldHits.length * 0.12);
      reasons.push(`Low-commitment signals: ${coldHits.slice(0, 3).join(', ')}.`);
    }

    if (SENIOR_TITLES.some((needle) => title.includes(needle))) {
      score += 0.2;
      reasons.push('Contact holds a senior or decision-making title.');
    } else if (MID_TITLES.some((needle) => title.includes(needle))) {
      score += 0.08;
      reasons.push('Contact is an individual contributor with relevant influence.');
    }

    if (fields.enriched === 'false') {
      score -= 0.1;
      reasons.push('Firmographics unavailable; scoring relies on the message alone.');
    }

    const sizeNumber = parseInt(companySize, 10);
    if (!Number.isNaN(sizeNumber)) {
      if (sizeNumber >= 200) {
        score += 0.12;
        reasons.push(`Company headcount (${companySize}) matches the ICP target segment.`);
      } else if (sizeNumber > 0 && sizeNumber < 20) {
        score -= 0.08;
        reasons.push(`Company headcount (${companySize}) is below the ICP target segment.`);
      }
    }

    if (industry && industry.includes('software')) {
      score += 0.05;
      reasons.push('Industry is adjacent to our core ICP.');
    }

    if (message.length > 260) {
      score += 0.05;
      reasons.push('Detailed message indicates a researched, higher-intent inquiry.');
    } else if (message.length > 0 && message.length < 60) {
      score -= 0.05;
      reasons.push('Very brief message gives little qualification context.');
    }

    // Ground the verdict in the retrieved context when it mentions an ICP term.
    const icpMatches = tokenize(context).filter((token) => token.length > 4).slice(0, 3);
    if (icpMatches.length > 0) {
      reasons.push(`ICP context considered: ${icpMatches.join(', ')}.`);
    }

    const clamped = Math.min(0.98, Math.max(0.05, score));
    const category: LeadAnalysis['category'] = clamped >= 0.72 ? 'Hot' : clamped >= 0.45 ? 'Warm' : 'Cold';

    // Confidence is a function of how decisive the evidence is, not of the score.
    const margin = Math.abs(clamped - 0.5) * 2;
    const confidence = Math.min(0.96, Math.max(0.3, 0.5 + margin * 0.4));

    const summary = buildSummary(fields, category);
    const nextAction = buildNextAction(category, fields);

    return {
      category,
      confidence: Number(confidence.toFixed(3)),
      summary,
      nextAction,
      reasons: reasons.slice(0, 6),
      signals: {
        budget: hotHits.some((k) => k.includes('budget') || k.includes('contract')) ? 'mentioned' : 'unknown',
        authority: SENIOR_TITLES.some((needle) => title.includes(needle)) ? 'decision maker' : 'unknown',
        need: message.length > 40 ? 'explicit' : 'implied',
        timeline: hotHits.some((k) => k.includes('quarter') || k.includes('month') || k.includes('urgent'))
          ? 'near term'
          : 'unknown',
        fit: industry ? industry : 'unknown',
      },
      risks: fields.enriched === 'false' ? ['No firmographics were available for this contact.'] : [],
    };
  }
}

/** Extracts `key: value` pairs from the rendered prompt. */
export function parsePromptFields(prompt: string): Record<string, string> {
  const fields: Record<string, string> = {};
  const pattern = /^([a-zA-Z][a-zA-Z0-9]*):\s*(.*)$/gm;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(prompt)) !== null) {
    const key = match[1]!;
    const value = match[2]!.trim();
    if (!fields[key]) fields[key] = value;
  }
  return fields;
}

function buildSummary(fields: Record<string, string>, category: LeadAnalysis['category']): string {
  const who = fields.name || 'The contact';
  const company = fields.company || fields.domain || 'an unknown company';
  const role = fields.title ? ` (${fields.title})` : '';
  const size = fields.companySize ? `, ${fields.companySize} employees` : '';
  const intent =
    category === 'Hot'
      ? 'Strong buying intent with a clear, near-term need'
      : category === 'Warm'
        ? 'Genuine interest that is still early-stage'
        : 'Low urgency with no concrete evaluation underway';
  return `${who}${role} from ${company}${size}. ${intent}. ${fields.message ? fields.message.slice(0, 180) : ''}`.trim();
}

function buildNextAction(category: LeadAnalysis['category'], fields: Record<string, string>): string {
  const channel = fields.email ? `email ${fields.email}` : 'email';
  switch (category) {
    case 'Hot':
      return `Respond within 1 hour via ${channel} and offer a 20-minute discovery call this week.`;
    case 'Warm':
      return `Send a personalised overview within 24 hours via ${channel} and propose a demo in the next 5 days.`;
    default:
      return `Add to the long-term nurture sequence and review in 30 days via ${channel}.`;
  }
}

export { parseLeadAnalysis };
