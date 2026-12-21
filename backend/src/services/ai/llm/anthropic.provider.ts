/**
 * Anthropic provider (Messages API with a tool for structured output).
 *
 * Anthropic models are steered to return strict JSON by giving them a single
 * tool whose input schema IS the contract. When `tool_choice` forces the tool,
 * the model's tool-input is the structured payload — no prose parsing needed.'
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

interface AnthropicResponse {
  content?: Array<{ type: string; text?: string; id?: string; input?: unknown; name?: string }>;
  usage?: { input_tokens?: number; output_tokens?: number };
  model?: string;
  stop_reason?: string;
}

export class AnthropicProvider implements LlmProvider {
  readonly name = 'anthropic';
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
    this.model = options.model ?? config.ai.anthropic.model;
  }

  async complete(request: LlmCompletionRequest): Promise<LlmCompletionResult> {
    const startedAt = Date.now();
    const fetchImpl = this.options.fetchImpl ?? globalThis.fetch;
    const baseUrl = (this.options.baseUrl ?? config.ai.anthropic.baseUrl).replace(/\/+$/, '');

    const controller = new AbortController();
    const timeout = setTimeout(
      () => controller.abort(),
      request.timeoutMs ?? config.ai.timeoutMs,
    );
    if (request.signal) {
      request.signal.addEventListener('abort', () => controller.abort(), { once: true });
    }

    try {
      const response = await fetchImpl(`${baseUrl}/v1/messages`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': this.options.apiKey,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify({
          model: this.model,
          max_tokens: request.maxTokens,
          temperature: request.temperature,
          system: request.system,
          messages: [{ role: 'user', content: request.user }],
          ...(request.jsonSchema
            ? {
                tools: [
                  {
                    name: 'record_lead_analysis',
                    description:
                      'Record the structured qualification verdict for this lead. Call exactly once.',
                    input_schema: request.jsonSchema,
                  },
                ],
                tool_choice: { type: 'tool', name: 'record_lead_analysis' },
              }
            : {}),
        }),
        signal: controller.signal,
      });

      if (!response.ok) {
        const body = await response.text().catch(() => '');
        const retryable = response.status === 429 || response.status >= 500;
        throw new LlmCallError(
          `Anthropic request failed with HTTP ${response.status}: ${body.slice(0, 300)}`,
          retryable,
          response.status,
        );
      }

      const payload = (await response.json()) as AnthropicResponse;
      const toolUse = payload.content?.find((block) => block.type === 'tool_use');
      const textBlock = payload.content?.find((block) => block.type === 'text');

      let rawText: string;
      if (toolUse && toolUse.input !== undefined) {
        rawText = JSON.stringify(toolUse.input);
      } else if (textBlock?.text) {
        rawText = textBlock.text;
      } else {
        throw new LlmResponseError('Anthropic returned an empty completion', '');
      }

      let analysis;
      try {
        analysis = parseLeadAnalysis(rawText);
      } catch (error) {
        throw new LlmResponseError(
          `Anthropic response failed schema validation: ${(error as Error).message}`,
          rawText,
        );
      }

      return {
        analysis,
        rawText,
        usage: {
          promptTokens: payload.usage?.input_tokens ?? null,
          completionTokens: payload.usage?.output_tokens ?? null,
          totalTokens:
            payload.usage?.input_tokens !== undefined || payload.usage?.output_tokens !== undefined
              ? (payload.usage.input_tokens ?? 0) + (payload.usage.output_tokens ?? 0)
              : null,
        },
        latencyMs: Date.now() - startedAt,
        model: payload.model ?? this.model,
        provider: this.name,
      };
    } catch (error) {
      if (error instanceof LlmCallError || error instanceof LlmResponseError) throw error;
      if ((error as { name?: string })?.name === 'AbortError') {
        throw new LlmCallError('Anthropic request timed out', true);
      }
      throw new LlmCallError(`Anthropic request failed: ${(error as Error)?.message}`, true);
    } finally {
      clearTimeout(timeout);
    }
  }
}
