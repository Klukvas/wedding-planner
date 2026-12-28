import { Inject, Injectable } from '@nestjs/common';
import { AppError } from '@wp/core/errors';
import type { Prisma } from '@wp/db';
import type { Logger } from '../../common/logger.js';
import { LOGGER } from '../../infra/tokens.js';
import { modeVerdict, type PaymentMode } from '../../providers/payments/mode.js';
import {
  PAYMENTS,
  type PaymentProvider,
  type ProviderEvent,
} from '../../providers/payments/payments.js';
import { BillingAlerts, type Alert, type Defer } from './alerts.js';

export type PaymentEffect = (
  event: ProviderEvent,
  tx: Prisma.TransactionClient,
  alert: Alert,
  defer: Defer,
) => Promise<void>;

/** Buyer details we have no use for; the merchant of record keeps them. */
const PERSONAL = new Set(['email', 'customer_email', 'custom_fields', 'billing_address']);
const PERSONAL_OF_CUSTOMER = new Set(['name', 'country']);

export function withoutBuyer(value: unknown, parent = ''): unknown {
  if (Array.isArray(value)) return value.map((item) => withoutBuyer(item, parent));
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(
        ([key]) => !PERSONAL.has(key) && !(parent === 'customer' && PERSONAL_OF_CUSTOMER.has(key)),
      )
      .map(([key, item]) => [key, withoutBuyer(item, key)]),
  );
}

/** A rejected event is kept under its own key, so a copy delivered after a fix still counts. */
export const rejectedEventId = (eventId: string) => `rejected:${eventId}`;

/** What an event said its mode was, short enough for an alert. */
function shown(mode: unknown): string {
  return typeof mode === 'string' ? JSON.stringify(mode.slice(0, 32)) : typeof mode;
}

/**
 * Verifies and records provider events. The event row and its effects commit together, so a
 * failed effect makes the provider deliver again. Without a registered effect the event is
 * kept with processedAt empty. An event from the other mode (test or live) changes nothing.
 */
@Injectable()
export class PaymentWebhooks {
  private readonly effects: PaymentEffect[] = [];

  constructor(
    private readonly alerts: BillingAlerts,
    @Inject(PAYMENTS) private readonly provider: PaymentProvider,
    @Inject(LOGGER) private readonly logger: Logger,
  ) {}

  register(effect: PaymentEffect): void {
    this.effects.push(effect);
  }

  async process(
    rawBody: Buffer,
    headers: Record<string, unknown>,
  ): Promise<'processed' | 'stored' | 'duplicate' | 'rejected'> {
    const mode = this.provider.mode;
    if (this.provider.name === 'off' || mode === null) throw new AppError('not_found');
    const event = this.provider.parseWebhook(rawBody, headers);
    const verdict = modeVerdict(mode, event.object);
    if (verdict === 'mismatch') return this.reject(event, mode);
    if (verdict === 'missing') {
      // The signature already proves the sender; dropping a real refund over it would be worse.
      this.logger.warn({ eventId: event.id, eventType: event.type }, 'Payment event has no mode');
    }
    return this.alerts.transaction(async (tx, alert, defer) => {
      const inserted = await tx.webhookEvent.createMany({
        data: {
          provider: this.provider.name,
          eventId: event.id,
          eventType: event.type,
          payload: withoutBuyer(event.object) as Prisma.InputJsonValue,
          occurredAt: event.occurredAt,
          processedAt: this.effects.length > 0 ? new Date() : null,
        },
        skipDuplicates: true,
      });
      if (inserted.count === 0) return 'duplicate';
      for (const effect of this.effects) await effect(event, tx, alert, defer);
      return this.effects.length > 0 ? 'processed' : 'stored';
    });
  }

  /**
   * Test cards must never buy a live plan, nor live money vanish into a test stand. The event
   * is answered with 200, so the provider stops sending it, and kept for the operator.
   */
  private reject(event: ProviderEvent, configured: PaymentMode): Promise<'rejected'> {
    const reported = shown(event.object.mode);
    this.logger.warn(
      { eventId: event.id, eventType: event.type, mode: reported, configured },
      'Payment event from the other mode rejected',
    );
    return this.alerts.transaction(async (tx, alert) => {
      const inserted = await tx.webhookEvent.createMany({
        data: {
          provider: this.provider.name,
          eventId: rejectedEventId(event.id),
          eventType: event.type,
          payload: withoutBuyer(event.object) as Prisma.InputJsonValue,
          occurredAt: event.occurredAt,
          processedAt: null,
        },
        skipDuplicates: true,
      });
      if (inserted.count > 0) {
        alert(
          `Payment event ${event.id} (${event.type}) rejected: mode ${reported}, expected ${configured}`,
        );
      }
      return 'rejected' as const;
    });
  }
}
