import { z } from 'zod';

/**
 * Structured output takes a subset of JSON Schema and refuses a request that steps outside it.
 * What cannot be sent is told in the description instead; the answer is still parsed with the
 * full schema.
 */
const KEPT = new Set([
  'type',
  'required',
  'enum',
  'const',
  '$ref',
  'additionalProperties',
  'title',
  'description',
]);
const FORMATS = new Set(['date-time', 'time', 'date', 'duration', 'email', 'uri', 'uuid']);
const HINTS = [
  'minimum',
  'maximum',
  'multipleOf',
  'minLength',
  'maxLength',
  'pattern',
  'minItems',
  'maxItems',
];

type Node = Record<string, unknown>;

function sendable(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(sendable);
  if (typeof node !== 'object' || node === null) return node;
  const out: Node = {};
  const hints: string[] = [];
  for (const [key, value] of Object.entries(node)) {
    if (KEPT.has(key)) out[key] = value;
    else if (key === 'items' || key === 'anyOf' || key === 'allOf') out[key] = sendable(value);
    else if (key === 'properties' || key === '$defs') {
      out[key] = Object.fromEntries(
        Object.entries(value as Node).map(([name, child]) => [name, sendable(child)]),
      );
    } else if (key === 'format' && FORMATS.has(value as string)) out[key] = value;
    else if (key === 'minItems' && (value as number) <= 1) out[key] = value;
    // The bounds of a safe integer say nothing worth telling.
    else if (HINTS.includes(key) && Math.abs(value as number) !== Number.MAX_SAFE_INTEGER) {
      hints.push(`${key} ${String(value)}`);
    }
  }
  if (hints.length) {
    out.description = [out.description, `Constraints: ${hints.join(', ')}.`]
      .filter(Boolean)
      .join(' ');
  }
  return out;
}

export const sentSchema = (schema: z.ZodType): Node => sendable(z.toJSONSchema(schema)) as Node;
