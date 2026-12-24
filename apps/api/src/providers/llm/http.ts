import type { z } from 'zod';
import type { LlmProvider, LlmRequest, LlmResult } from './llm.js';
import { sentSchema } from './schema.js';

export interface HttpLlmOptions {
  /** "messages": POST {base}/v1/messages; "chat_completions": POST {base}/v1/chat/completions. */
  format: 'messages' | 'chat_completions';
  baseUrl: string;
  apiKey: string;
  model: string;
  /** Provider-specific headers such as a required API version. */
  extraHeaders: Record<string, string>;
  /** Provider-specific body fields, merged last. */
  extraBody: Record<string, unknown>;
}

interface MessagesResponse {
  model?: string;
  stop_reason?: string;
  content?: { type: string; text?: string }[];
  usage?: { input_tokens?: number; output_tokens?: number };
}

interface ChatResponse {
  model?: string;
  choices?: { finish_reason?: string; message?: { content?: string; refusal?: string | null } }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number };
}

export class HttpLlm implements LlmProvider {
  readonly name = 'http';

  constructor(
    private readonly options: HttpLlmOptions,
    private readonly fetcher: typeof fetch = fetch,
  ) {}

  async generate<S extends z.ZodType>(request: LlmRequest<S>): Promise<LlmResult<z.output<S>>> {
    const jsonSchema = sentSchema(request.schema);
    const messages = this.options.format === 'messages';
    const maxTokens = request.maxTokens ?? 16_000;
    const body = messages
      ? {
          model: this.options.model,
          max_tokens: maxTokens,
          system: request.system,
          messages: [{ role: 'user', content: request.prompt }],
          output_config: { format: { type: 'json_schema', schema: jsonSchema } },
        }
      : {
          model: this.options.model,
          max_tokens: maxTokens,
          messages: [
            { role: 'system', content: request.system },
            { role: 'user', content: request.prompt },
          ],
          response_format: {
            type: 'json_schema',
            json_schema: { name: request.task, schema: jsonSchema, strict: true },
          },
        };
    const auth: Record<string, string> = messages
      ? { 'x-api-key': this.options.apiKey }
      : { Authorization: `Bearer ${this.options.apiKey}` };
    const path = messages ? '/v1/messages' : '/v1/chat/completions';

    const response = await this.fetcher(`${this.options.baseUrl.replace(/\/$/, '')}${path}`, {
      method: 'POST',
      signal: AbortSignal.timeout(90_000),
      headers: { 'Content-Type': 'application/json', ...auth, ...this.options.extraHeaders },
      body: JSON.stringify({ ...body, ...this.options.extraBody }),
    });
    if (!response.ok) throw new Error(`Text generation provider answered ${response.status}`);
    const json = (await response.json()) as MessagesResponse & ChatResponse;

    const choice = json.choices?.[0];
    const stop = messages ? json.stop_reason : choice?.finish_reason;
    const complete = messages ? stop === 'end_turn' : stop === 'stop';
    // A refusal or a cut-off answer is not data, even when it parses.
    if (!complete || choice?.message?.refusal) {
      throw new Error(`Text generation stopped without a complete answer: ${stop ?? 'unknown'}`);
    }
    const text = messages
      ? (json.content ?? [])
          .filter((block) => block.type === 'text')
          .map((block) => block.text ?? '')
          .join('')
      : (choice?.message?.content ?? '');

    return {
      data: request.schema.parse(JSON.parse(text)),
      provider: this.name,
      model: json.model ?? this.options.model,
      inputTokens: json.usage?.input_tokens ?? json.usage?.prompt_tokens,
      outputTokens: json.usage?.output_tokens ?? json.usage?.completion_tokens,
    };
  }
}
