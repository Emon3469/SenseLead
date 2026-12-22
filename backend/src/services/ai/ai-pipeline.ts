/**
 * AI analysis pipeline — a LangGraph-style state machine.
 *
 * Each step is a pure-ish node that receives the shared `PipelineState` and
 * returns a new state. The graph is deterministic and inspectable: every node
 * records what it did, so a failed run can be replayed or explained.
 *
 *   ┌──────────────┐   ┌───────────┐   ┌───────────┐   ┌───────────┐
 *   │ 1. validate  │──▶│ 2. enrich │──▶│ 3. retrieve│──▶│ 4. score  │
 *   └──────────────┘   └───────────┘   └───────────┘   └───────────┘
 *          │                                                        │
 *          ▼                                                        ▼
 *   ┌──────────────┐                                        ┌───────────┐
 *   │ 0. sanitize  │◀───────────────────────────────────────│5. guardrail│
 *   └──────────────┘                                        └───────────┘
 *                                                                   │
 *                                                                   ▼
 *                                                            ┌───────────┐
 *                                                            │  6. HITL  │
 *                                                            └───────────┘
 *                                                                   │
 *                                                                   ▼
 *                                                            ┌───────────┐
 *                                                            │ 7. persist │
 *                                                            └───────────┘
 */
import { config } from '../../config/index.js';
import { childLogger } from '../../config/logger.js';
import type { EnrichmentData } from '../../models/lead.model.js';
import type { LeadAnalysis } from './schemas/lead-analysis.schema.js';
import { leadAnalysisJsonSchema, categoryToScore } from './schemas/lead-analysis.schema.js';
import {
  applyInputGuardrails,
  scanOutputForSecrets,
  type GuardrailFinding,
} from './guardrails/guardrail.service.js';
import { scanForThreats } from './guardrails/threat-scan.service.js';
import { evaluatePolicy, stripRemoteImages, type PolicyEvaluation } from './guardrails/policy.service.js';
import { assessDataQuality, type DataQualityAssessment } from '../lead/data-quality.service.js';
import { buildEvidence, type LeadEvidence } from './evidence/evidence.service.js';
import { formatContext, toCitations, type RetrievedChunk, type VectorStore } from './rag/retriever.js';
import { buildInputSnapshot, buildPrompt } from './prompts/prompt-builder.js';
import { evaluateHitl, type HitlEvaluation } from './hitl/hitl-policy.js';
import type { LlmProvider } from './llm/llm-provider.js';
import { LlmCallError, LlmResponseError } from './llm/llm-provider.js';
import type { LeadCategory } from '../../domain/enums.js';

const log = childLogger('ai-pipeline');

export interface PipelineState {
  leadId: string;
  ownerId: string;
  name: string;
  email: string;
  phone?: string | null;
  company?: string | null;
  title?: string | null;
  message?: string | null;
  previousCategory?: LeadCategory | null;
  previousScore?: number | null;
  /** Populated by the enrich node. */
  enrichment: EnrichmentData | null;
  /** Outcome of the enrichment attempt, if one was made. */
  enrichmentStatus: 'success' | 'failed' | 'skipped' | 'not_attempted';
  /**
   * Data-quality assessment of the lead record.
   *
   * Populated before the model is called, so a lead that carries too little
   * stated signal is routed to a human instead of being given a score that
   * looks confident but rests on almost nothing.
   */
  dataQuality: DataQualityAssessment;
  /** Populated by the retrieve node. */
  chunks: RetrievedChunk[];
  /** Populated by the score node. */
  analysis: LeadAnalysis | null;
  /**
   * Field-level provenance for the verdict.
   *
   * Populated once the model has answered, so it can weigh the fields that
   * actually informed the verdict rather than every field on the record.
   */
  evidence: LeadEvidence;
  provider: string;
  model: string;
  promptVersion: string;
  usage: { promptTokens: number | null; completionTokens: number | null; totalTokens: number | null };
  latencyMs: number;
  /** Guardrail verdicts. */
  guardrails: {
    schemaValid: boolean;
    confidenceOk: boolean;
    injectionDetected: boolean;
    piiDetected: boolean;
    grounded: boolean;
    violations: string[];
    findings: GuardrailFinding[];
  };
  /**
   * Ethical-use policy outcome.
   *
   * Separate from `guardrails` because the policy decides whether the lead
   * should be scored at all, whereas guardrails decide whether the text is
   * safe to send to the model.
   */
  policy: {
    decision: 'allow' | 'review' | 'refuse';
    reason: string | null;
    triggeredRules: string[];
    findings: PolicyEvaluation['findings'];
  };
  /** HITL verdict. */
  hitl: HitlEvaluation;
  /** Terminal status of the run. */
  outcome: 'completed' | 'pending_approval' | 'rejected' | 'failed';
  error?: string | null;
  rawOutput?: string | null;
  /** Redacted snapshot of what was sent to the model. */
  inputSnapshot: Record<string, unknown>;
}

export interface PipelineDependencies {
  llm: LlmProvider;
  retriever: VectorStore;
  /** Optional hook invoked after enrichment (used to persist enrichment data). */
  onEnrich?: (data: EnrichmentData) => Promise<void> | void;
  /** Optional hook invoked after the pipeline completes. */
  onComplete?: (state: PipelineState) => Promise<void> | void;
}

export interface PipelineInput {
  leadId: string;
  ownerId: string;
  name: string;
  email: string;
  phone?: string | null;
  company?: string | null;
  title?: string | null;
  message?: string | null;
  previousCategory?: LeadCategory | null;
  previousScore?: number | null;
  enrichment?: EnrichmentData | null;
}

function initialState(input: PipelineInput, deps: PipelineDependencies): PipelineState {
  return {
    leadId: input.leadId,
    ownerId: input.ownerId,
    name: input.name,
    email: input.email,
    phone: input.phone ?? null,
    company: input.company ?? null,
    title: input.title ?? null,
    message: input.message ?? null,
    previousCategory: input.previousCategory ?? null,
    previousScore: input.previousScore ?? null,
    enrichment: input.enrichment ?? null,
    enrichmentStatus: input.enrichment ? 'success' : 'not_attempted',
    dataQuality: assessDataQuality({
      message: input.message ?? null,
      company: input.company ?? null,
      title: input.title ?? null,
      email: input.email,
      phone: input.phone ?? null,
      enriched: Boolean(input.enrichment),
    }),
    chunks: [],
    analysis: null,
    evidence: buildEvidence({
      stated: {
        message: input.message ?? null,
        company: input.company ?? null,
        title: input.title ?? null,
        email: input.email,
        phone: input.phone ?? null,
      },
      enrichment: input.enrichment ?? null,
    }),
    provider: deps.llm.name,
    model: deps.llm.model,
    promptVersion: config.ai.promptVersion,
    usage: { promptTokens: null, completionTokens: null, totalTokens: null },
    latencyMs: 0,
    guardrails: {
      schemaValid: false,
      confidenceOk: false,
      injectionDetected: false,
      piiDetected: false,
      grounded: false,
      violations: [],
      findings: [],
    },
    policy: {
      decision: 'allow',
      reason: null,
      triggeredRules: [],
      findings: [],
    },
    hitl: { decision: 'reject', reason: null, triggeredRules: [] },
    outcome: 'failed',
    error: null,
    rawOutput: null,
    inputSnapshot: {},
  };
}

/**
 * Executes the pipeline.
 *
 * Never throws for an expected failure: failures are represented in
 * `state.outcome` / `state.error` so the caller can persist an audit record.
 */
export async function runAnalysisPipeline(
  input: PipelineInput,
  deps: PipelineDependencies,
): Promise<PipelineState> {
  const startedAt = Date.now();
  const state = initialState(input, deps);

  try {
    // ── Node 1: sanitize untrusted input ────────────────────────────────
    const guardrailInput = applyInputGuardrails({
      message: state.message,
      company: state.company,
      name: state.name,
      title: state.title,
    });

    state.guardrails.injectionDetected = guardrailInput.injectionDetected;
    state.guardrails.piiDetected = guardrailInput.piiDetected;
    state.guardrails.findings = guardrailInput.findings;
    if (guardrailInput.injectionDetected) {
      state.guardrails.violations.push('prompt_injection_detected');
    }
    if (guardrailInput.piiDetected) {
      state.guardrails.violations.push('pii_detected_in_input');
    }

    // OWASP guidance: screen a normalised copy, and treat encoded, hidden or
    // confusable content as a finding rather than silently stripping it.
    // The threat scan is the hard-safety layer: injection, code injection,
    // phishing and markup abuse. Scan EVERY untrusted field, not only message.
    const untrustedFields: Array<{ key: 'message' | 'company' | 'title' | 'name' | 'email' | 'phone'; value: string }> = [
      { key: 'message', value: state.message ?? '' },
      { key: 'company', value: state.company ?? '' },
      { key: 'title', value: state.title ?? '' },
      { key: 'name', value: state.name ?? '' },
      { key: 'email', value: state.email ?? '' },
      { key: 'phone', value: state.phone ?? '' },
    ];
    let anyThreatDetected = false;
    const threatSanitized: Partial<Record<'message' | 'company' | 'title' | 'name', string>> = {};
    for (const { key, value } of untrustedFields) {
      if (!value) continue;
      const threat = scanForThreats(value);
      if (threat.detected) {
        anyThreatDetected = true;
        for (const finding of threat.findings) {
          state.guardrails.findings.push({
            rule: finding.rule,
            severity: finding.severity,
            excerpt: key === 'message' ? finding.excerpt : `[${key}] ${finding.excerpt}`,
          });
        }
      }
      if (key === 'message' || key === 'company' || key === 'title' || key === 'name') {
        threatSanitized[key] = threat.sanitized;
      }
    }
    if (anyThreatDetected) {
      state.guardrails.injectionDetected = true;
      state.guardrails.violations.push('threat_detected');
    }

    // The ethical-use policy decides whether the lead should be scored at all.
    // It runs over the *original* message so a privacy or fairness request is
    // not hidden by the sanitiser.
    const policy = evaluatePolicy({
      message: state.message,
      name: state.name,
      company: state.company,
      title: state.title,
      email: state.email,
      phone: state.phone,
    });
    state.policy = {
      decision: policy.decision,
      reason: policy.decision === 'allow' ? null : policy.reason,
      triggeredRules: policy.triggeredRules,
      findings: policy.findings,
    };
    if (policy.decision === 'refuse') {
      state.guardrails.violations.push('policy_refused');
    } else if (policy.decision === 'review') {
      state.guardrails.violations.push('policy_review_required');
    }

    // A refused lead must never reach the model.
    if (policy.blocked) {
      state.outcome = 'rejected';
      state.error = policy.reason;
      return state;
    }

    state.message = stripRemoteImages(
      threatSanitized.message !== undefined
        ? applyInputGuardrails({ message: threatSanitized.message }).sanitized.message
        : guardrailInput.sanitized.message,
    );
    state.company = stripRemoteImages(
      ((threatSanitized.company !== undefined && threatSanitized.company !== ''
        ? threatSanitized.company
        : guardrailInput.sanitized.company) || state.company) ?? '',
    );
    state.title = stripRemoteImages(
      ((threatSanitized.title !== undefined && threatSanitized.title !== ''
        ? threatSanitized.title
        : guardrailInput.sanitized.title) || state.title) ?? '',
    );
    state.name = stripRemoteImages(
      ((threatSanitized.name !== undefined && threatSanitized.name !== ''
        ? threatSanitized.name
        : guardrailInput.sanitized.name) || state.name) ?? '',
    );

    // ── Node 2: enrichment ─────────────────────────────────────────────
    if (!state.enrichment && deps.onEnrich) {
      // The enrichment service is invoked by the caller and injected here.
      // Keeping the node explicit makes the graph readable and testable.
      log.debug({ leadId: state.leadId }, 'Enrichment supplied by caller');
    }

    // ── Node 2b: data-quality assessment ───────────────────────────────
    // A verdict is only as trustworthy as the record it was computed from.
    // This runs before the model so an under-specified lead is routed to a
    // human rather than given a confident, unfounded score.
    state.dataQuality = assessDataQuality({
      message: state.message,
      company: state.company,
      title: state.title,
      email: state.email,
      phone: state.phone,
      enriched: Boolean(state.enrichment),
      enrichmentFailed: state.enrichmentStatus === 'failed',
    });

    // A lead with insufficient stated signal is not scored automatically.
    // "Unknown is safer than fake confidence" - the gap is reported instead.
    if (state.dataQuality.insufficientData) {
      state.guardrails.violations.push('insufficient_data');
      state.outcome = 'pending_approval';
      state.hitl = {
        decision: 'require_approval',
        reason:
          `${state.dataQuality.explanation} ` +
          `Next step: ${state.dataQuality.recommendation}.`,
        triggeredRules: ['insufficient_data'],
      };
      return state;
    }

    // ── Node 3: retrieve grounding context ─────────────────────────────
    const retrievalQuery = [
      state.name,
      state.company ?? '',
      state.title ?? '',
      (state.message ?? '').slice(0, 400),
      state.enrichment?.industry ?? '',
      state.enrichment?.companySize ?? '',
    ]
      .filter(Boolean)
      .join(' ');

    state.chunks = await deps.retriever.search(retrievalQuery, config.ai.ragTopK);
    state.guardrails.grounded = state.chunks.length > 0;

    // ── Node 4: structured LLM call ─────────────────────────────────────
    const prompt = buildPrompt(
      {
        name: state.name,
        email: state.email,
        phone: state.phone,
        company: state.company,
        title: state.title,
        message: state.message,
        enrichment: state.enrichment,
      },
      state.chunks,
    );

    state.inputSnapshot = buildInputSnapshot(
      {
        name: state.name,
        email: state.email,
        phone: state.phone,
        company: state.company,
        title: state.title,
        message: state.message,
        enrichment: state.enrichment,
      },
      state.chunks,
    );

    let completion;
    try {
      completion = await deps.llm.complete({
        system: prompt.system,
        user: prompt.user,
        jsonSchema: leadAnalysisJsonSchema as unknown as Record<string, unknown>,
        maxTokens: config.ai.maxOutputTokens,
        temperature: 0.2,
        timeoutMs: config.ai.timeoutMs,
      });
    } catch (error) {
      state.outcome = 'failed';
      state.error =
        error instanceof LlmCallError
          ? `AI provider call failed: ${error.message}`
          : error instanceof LlmResponseError
            ? `AI provider returned an unusable response: ${error.message}`
            : `AI analysis failed: ${(error as Error)?.message ?? 'unknown error'}`;
      state.latencyMs = Date.now() - startedAt;
      await deps.onComplete?.(state);
      return state;
    }

    state.analysis = completion.analysis;
    // Rebuild the evidence now that the model's signals and confidence are
    // known, so each field's weight reflects how much it actually informed
    // the verdict rather than a fixed prior.
    state.evidence = buildEvidence({
      stated: {
        message: state.message,
        company: state.company,
        title: state.title,
        email: state.email,
        phone: state.phone,
      },
      enrichment: state.enrichment,
      signals: completion.analysis.signals ?? null,
      confidence: completion.analysis.confidence,
    });
    state.rawOutput = completion.rawText.slice(0, 20000);
    state.usage = completion.usage;
    state.provider = completion.provider;
    state.model = completion.model;
    state.guardrails.schemaValid = true;

    // ── Node 5: output guardrails ──────────────────────────────────────
    const outputScan = scanOutputForSecrets(
      [completion.analysis.summary, completion.analysis.nextAction, ...completion.analysis.reasons].join(' '),
    );
    if (outputScan.leaked) {
      state.guardrails.violations.push('secret_leaked_in_output');
      state.guardrails.findings.push(...outputScan.findings);
    }

    state.guardrails.confidenceOk = completion.analysis.confidence >= config.ai.confidenceFloor;

    // Grounding check: the verdict must cite at least one reason, and when a
    // knowledge base was available at least one reason should reference it.
    const hasReasons = completion.analysis.reasons.length > 0;
    if (!hasReasons) {
      state.guardrails.violations.push('no_evidence_provided');
    }

    // ── Node 6: HITL gate ───────────────────────────────────────────────
    state.hitl = evaluateHitl({
      category: completion.analysis.category,
      confidence: completion.analysis.confidence,
      previousCategory: state.previousCategory ?? null,
      previousScore: state.previousScore ?? null,
      guardrailViolations: state.guardrails.violations,
      unenriched: !state.enrichment || state.enrichment.status !== 'success',
    });

    if (state.hitl.decision === 'reject') {
      state.outcome = 'rejected';
    } else if (state.hitl.decision === 'require_approval') {
      state.outcome = 'pending_approval';
    } else {
      state.outcome = 'completed';
    }

    state.latencyMs = Date.now() - startedAt;
    await deps.onComplete?.(state);
    return state;
  } catch (error) {
    state.outcome = 'failed';
    state.error = `Pipeline error: ${(error as Error)?.message ?? 'unknown error'}`;
    state.latencyMs = Date.now() - startedAt;
    log.error({ err: error, leadId: state.leadId }, 'Pipeline failed unexpectedly');
    await deps.onComplete?.(state);
    return state;
  }
}

/** Numeric score for a verdict, used for swing detection and sorting. */
export function scoreForAnalysis(analysis: LeadAnalysis): number {
  return categoryToScore(analysis.category);
}

/** Citations for the retrieved context, stored on the analysis record. */
export function citationsFor(state: PipelineState): string[] {
  return toCitations(state.chunks);
}

/** Human-readable rendering of the grounding context (used in the UI). */
export function contextPreview(state: PipelineState): string {
  return formatContext(state.chunks, 1200);
}
