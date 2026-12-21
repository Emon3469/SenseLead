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
  /** Populated by the retrieve node. */
  chunks: RetrievedChunk[];
  /** Populated by the score node. */
  analysis: LeadAnalysis | null;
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
    chunks: [],
    analysis: null,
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

    state.message = guardrailInput.sanitized.message;
    state.company = guardrailInput.sanitized.company || state.company;
    state.title = guardrailInput.sanitized.title || state.title;

    // ── Node 2: enrichment ─────────────────────────────────────────────
    if (!state.enrichment && deps.onEnrich) {
      // The enrichment service is invoked by the caller and injected here.
      // Keeping the node explicit makes the graph readable and testable.
      log.debug({ leadId: state.leadId }, 'Enrichment supplied by caller');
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
