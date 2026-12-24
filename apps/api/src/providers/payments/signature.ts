import { createHmac } from 'node:crypto';
import { AppError } from '@wp/core/errors';
import { safeEqual } from '@wp/core/tokens';
import { z } from 'zod';
import type { ProviderEvent } from './payments.js';

export const SIGNATURE_HEADER = 'creem-signature';

export const signBody = (rawBody: Buffer | string, secret: string): string =>
  createHmac('sha256', secret).update(rawBody).digest('hex');

const envelope = z.object({
  id: z.string().min(1).max(200),
  eventType: z.string().min(1).max(100),
  created_at: z.number().int().positive(),
  object: z.record(z.string(), z.unknown()),
});

/** Both providers use the same signature scheme and event envelope. */
export function parseSignedEvent(
  rawBody: Buffer,
  headers: Record<string, unknown>,
  secret: string,
): ProviderEvent {
  const signature = headers[SIGNATURE_HEADER];
  if (typeof signature !== 'string' || !safeEqual(signature, signBody(rawBody, secret))) {
    throw new AppError('unauthenticated', 'Invalid webhook signature');
  }
  let json: unknown;
  try {
    json = JSON.parse(rawBody.toString('utf8'));
  } catch {
    throw new AppError('bad_request', 'Webhook body is not JSON');
  }
  const parsed = envelope.safeParse(json);
  if (!parsed.success) throw new AppError('bad_request', 'Unexpected webhook shape');
  return {
    id: parsed.data.id,
    type: parsed.data.eventType,
    occurredAt: new Date(parsed.data.created_at),
    object: parsed.data.object,
  };
}
