import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { LlmProvider, LlmRequest, LlmResult } from './llm.js';

export type FakeResponder = (request: { system: string; prompt: string }, seed: number) => unknown;

interface JsonSchema {
  type?: string | string[];
  properties?: Record<string, JsonSchema>;
  items?: JsonSchema;
  enum?: unknown[];
  const?: unknown;
  anyOf?: JsonSchema[];
  oneOf?: JsonSchema[];
  pattern?: string;
  format?: string;
  minLength?: number;
  maxLength?: number;
  minimum?: number;
  maximum?: number;
  minItems?: number;
  maxItems?: number;
}

/** Builds a value that satisfies a simple JSON schema, the same one for the same seed. */
export function sampleFromSchema(schema: JsonSchema, seed: number, name = 'value'): unknown {
  if (schema.const !== undefined) return schema.const;
  if (schema.enum) return schema.enum[seed % schema.enum.length];
  const variants = schema.anyOf ?? schema.oneOf;
  if (variants) return sampleFromSchema(variants[0]!, seed, name);
  const type = Array.isArray(schema.type) ? schema.type[0] : schema.type;
  switch (type) {
    case 'object':
      return Object.fromEntries(
        Object.entries(schema.properties ?? {}).map(([key, child], index) => [
          key,
          sampleFromSchema(child, seed + index, key),
        ]),
      );
    case 'array': {
      const length = Math.max(schema.minItems ?? 1, Math.min(2, schema.maxItems ?? 2));
      return Array.from({ length }, (_, index) =>
        sampleFromSchema(schema.items ?? {}, seed + index, name),
      );
    }
    case 'integer':
    case 'number':
      return Math.min(schema.maximum ?? Infinity, (schema.minimum ?? 0) + (seed % 10));
    case 'boolean':
      return seed % 2 === 0;
    case 'string': {
      if (schema.pattern?.includes('#')) {
        return `#${(seed % 0xffffff).toString(16).padStart(6, '0')}`;
      }
      if (schema.format === 'uri') return 'https://example.test/sample';
      if (schema.format === 'email') return 'sample@example.test';
      const text = `Sample ${name}`.padEnd(schema.minLength ?? 0, '.');
      return text.slice(0, schema.maxLength ?? text.length);
    }
    default:
      return null;
  }
}

export class FakeLlm implements LlmProvider {
  readonly name = 'fake';
  private readonly responders = new Map<string, FakeResponder>();

  /** Feature modules register a realistic answer for their task. */
  register(task: string, responder: FakeResponder): void {
    this.responders.set(task, responder);
  }

  async generate<S extends z.ZodType>(request: LlmRequest<S>): Promise<LlmResult<z.output<S>>> {
    const seed = createHash('sha256')
      .update(`${request.task}\n${request.system}\n${request.prompt}`)
      .digest()
      .readUInt32BE(0);
    const responder = this.responders.get(request.task);
    const raw = responder
      ? responder(request, seed)
      : sampleFromSchema(z.toJSONSchema(request.schema) as JsonSchema, seed);
    return { data: request.schema.parse(raw), provider: this.name, model: 'fake' };
  }
}
