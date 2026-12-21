/**
 * LLM provider interface.
 *
 * The AI pipeline depends on this contract only. Adding a provider means
 * implementing this interface and registering it in the composition root —
 * no pipeline code changes (Open/Closed principle).
 */
import type { LeadAnalysis } from '../schemas/lead-analysis.schema.js';

export interface LlmMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface LlmCompletionRequest {
  system: string;
  user: string;
  /** Strict JSON Schema for providers that support structured outputs. */
  jsonSchema?: Record<string, unknown>;
  maxTokens: number;
  temperature: number;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface LlmTokenUsage {
  promptTokens: number | null;
  completionTokens: number | null;
  totalTokens: number | null;
}

export interface LlmCompletionResult {
  /** Parsed, schema-validated analysis. */
  analysis: LeadAnalysis;
  /** Raw text as returned by the provider (truncated). */
  rawText: string;
  usage: LlmTokenUsage;
  latencyMs: number;
  model: string;
  provider: string;
}

export interface LlmProvider {
  readonly name: string;
  readonly model: string;
  readonly offline: boolean;
  complete(request: LlmCompletionRequest): Promise<LlmCompletionResult>;
}

/** Raised when the provider returns a response we cannot use. */
export class LlmResponseError extends Error {
  constructor(
    message: string,
    readonly rawText: string = '',
  ) {
    super(message);
    this.name = 'LlmResponseError';
  }
}

/** Raised when the provider call itself fails (network, auth, timeout). */
export class LlmCallError extends Error {
  constructor(
    message: string,
    readonly retryable: boolean,
    readonly statusCode?: number,
  ) {
    super(message);
    this.name = 'LlmCallError';
  }
}
