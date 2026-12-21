/**
 * OpenAI provider (Chat Completions with strict JSON schema output).
 *
 * Uses the `json_schema` response format when the model supports it, which
 * makes the provider return schema-conformant JSON rather than hoping the
 * model complies with instructions alone.
 */
import {
  LlmCallError,
  LlmResponseError,
  type LlmCompletionRequest,
  type LlmCompletionResult,
  type LlmProvider,
} from './llm-provider.js';
import { parseLeadAnalysis } from '../schemas/lead-analysis.schema.js';
import { config } from '../../../config/index.js';

interface OpenAiResponse {
  choices?: Array<{ message?: { content?: string | null } }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
  model?: string;
}

export class OpenAiProvider implements LlmProvider {
  readonly name = 'openai';
  readonly offline = false;
  readonly model: string;

  constructor(
    private readonly options: {
      apiKey: string;
      model?: string;
      baseUrl?: string;
      fetchImpl?: typeof fetch;
    },
  ) {
    this.model = options.model ?? config.ai.openai.model;
  }

  async complete(request: LlmCompletionRequest): Promise<LlmCompletionResult> {
    const startedAt = Date.now();
    const fetchImpl = this.options.fetchImpl ?? globalThis.fetch;
    const baseUrl = (this.options.baseUrl ?? config.ai.openai.baseUrl).replace(/\/+$/, '');

    const controller = new AbortController();
    const timeout = setTimeout(
      () => controller.abort(),
      request.timeoutMs ?? config.ai.timeoutMs,
    );
    if (request.signal) {
      request.signal.addEventListener('abort', () => controller.abort(), { once: true });
    }

    try {
      const response = await fetchImpl(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.options.apiKey}`,
        },
        body: JSON.stringify({
          model: this.model,
          messages: [
            { role: 'system', content: request.system },
            { role: 'user', content: request.user },
          ],
          max_tokens: request.maxTokens,
          temperature: request.temperature,
          response_format: request.jsonSchema
            ? {
                type: 'json_schema',
                json_schema: {
                  name: 'lead_analysis',
                  strict: true,
                  schema: request.jsonSchema,
                },
              }
            : { type: 'json_object' },
        }),
        signal: controller.signal,
      });

      if (!response.ok) {
        const body = await response.text().catch(() => '');
        const retryable = response.status === 429 || response.status >= 500;
        throw new LlmCallError(
          `OpenAI request failed with HTTP ${response.status}: ${body.slice(0, 300)}`,
          retryable,
          response.status,
        );
      }

      const payload = (await response.json()) as OpenAiResponse;
      const content = payload.choices?.[0]?.message?.content;
      if (!content) {
        throw new LlmResponseError('OpenAI returned an empty completion', '');
      }

      let analysis;
      try {
        analysis = parseLeadAnalysis(content);
      } catch (error) {
        throw new LlmResponseError(
          `OpenAI response failed schema validation: ${(error as Error).message}`,
          content,
        );
      }

      return {
        analysis,
        rawText: content,
        usage: {
          promptTokens: payload.usage?.prompt_tokens ?? null,
          completionTokens: payload.usage?.completion_tokens ?? null,
          totalTokens: payload.usage?.total_tokens ?? null,
        },
        latencyMs: Date.now() - startedAt,
        model: payload.model ?? this.model,
        provider: this.name,
      };
    } catch (error) {
      if (error instanceof LlmCallError || error instanceof LlmResponseError) throw error;
      if ((error as { name?: string })?.name === 'AbortError') {
        throw new LlmCallError('OpenAI request timed out', true);
      }
      throw new LlmCallError(`OpenAI request failed: ${(error as Error)?.message}`, true);
    } finally {
      clearTimeout(timeout);
    }
  }
}
