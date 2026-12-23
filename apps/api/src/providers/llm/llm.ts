import type { z } from 'zod';

export interface LlmRequest<S extends z.ZodType> {
  /** Stable name of the use case; also selects the fake responder. */
  task: string;
  system: string;
  prompt: string;
  /** The answer must satisfy this schema; it is sent to the provider and checked on return. */
  schema: S;
  maxTokens?: number;
}

export interface LlmResult<T> {
  data: T;
  provider: string;
  model: string;
  inputTokens?: number;
  outputTokens?: number;
}

export interface LlmProvider {
  readonly name: string;
  generate<S extends z.ZodType>(request: LlmRequest<S>): Promise<LlmResult<z.output<S>>>;
}

export const LLM = Symbol('LLM');
