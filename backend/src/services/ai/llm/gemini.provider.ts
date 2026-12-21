/**
 * Google Gemini provider (generateContent with a responseSchema).
 *
 * Gemini supports a JSON-schema `responseSchema` natively, so structured
 * output is enforced by the API rather than by prompting.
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

interface GeminiResponse {
  candidates?: Array<{
    content?: { parts?: Array<{ text?: string }> };
    finishReason?: string;
  }>;
  usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; totalTokenCount?: number };
  modelVersion?: string;
}

export class GeminiProvider implements LlmProvider {
  readonly name = 'gemini';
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
    this.model = options.model ?? config.ai.gemini.model;
  }

  async complete(request: LlmCompletionRequest): Promise<LlmCompletionResult> {
    const startedAt = Date.now();
    const fetchImpl = this.options.fetchImpl ?? globalThis.fetch;
    const baseUrl = (this.options.baseUrl ?? config.ai.gemini.baseUrl).replace(/\/+$/, '');
    const url = `${baseUrl}/models/${this.model}:generateContent?key=${encodeURIComponent(this.options.apiKey)}`;

    const controller = new AbortController();
    const timeout = setTimeout(
      () => controller.abort(),
      request.timeoutMs ?? config.ai.timeoutMs,
    );
    if (request.signal) {
      request.signal.addEventListener('abort', () => controller.abort(), { once: true });
    }

    try {
      const response = await fetchImpl(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: request.system }] },
          contents: [{ role: 'user', parts: [{ text: request.user }] }],
          generationConfig: {
            maxOutputTokens: request.maxTokens,
            temperature: request.temperature,
            ...(request.jsonSchema
              ? {
                  responseMimeType: 'application/json',
                  responseSchema: request.jsonSchema,
                }
              : {}),
          },
        }),
        signal: controller.signal,
      });

      if (!response.ok) {
        const body = await response.text().catch(() => '');
        const retryable = response.status === 429 || response.status >= 500;
        throw new LlmCallError(
          `Gemini request failed with HTTP ${response.status}: ${body.slice(0, 300)}`,
          retryable,
          response.status,
        );
      }

      const payload = (await response.json()) as GeminiResponse;
      const parts = payload.candidates?.[0]?.content?.parts ?? [];
      const rawText = parts.map((part) => part.text ?? '').join('');
      if (!rawText) {
        throw new LlmResponseError('Gemini returned an empty completion', '');
      }

      let analysis;
      try {
        analysis = parseLeadAnalysis(rawText);
      } catch (error) {
        throw new LlmResponseError(
          `Gemini response failed schema validation: ${(error as Error).message}`,
          rawText,
        );
      }

      return {
        analysis,
        rawText,
        usage: {
          promptTokens: payload.usageMetadata?.promptTokenCount ?? null,
          completionTokens: payload.usageMetadata?.candidatesTokenCount ?? null,
          totalTokens: payload.usageMetadata?.totalTokenCount ?? null,
        },
        latencyMs: Date.now() - startedAt,
        model: payload.modelVersion ?? this.model,
        provider: this.name,
      };
    } catch (error) {
      if (error instanceof LlmCallError || error instanceof LlmResponseError) throw error;
      if ((error as { name?: string })?.name === 'AbortError') {
        throw new LlmCallError('Gemini request timed out', true);
      }
      throw new LlmCallError(`Gemini request failed: ${(error as Error)?.message}`, true);
    } finally {
      clearTimeout(timeout);
    }
  }
}
