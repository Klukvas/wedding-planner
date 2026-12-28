import { Inject, Injectable } from '@nestjs/common';
import { AppError } from '@wp/core/errors';
import type { Prisma } from '@wp/db';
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

/**
 * Verifies and records provider events. The event row and its effects commit together, so a
 * failed effect makes the provider deliver again. Without a registered effect the event is
 * kept with processedAt empty.
 */
@Injectable()
export class PaymentWebhooks {
  private readonly effects: PaymentEffect[] = [];

  constructor(
    private readonly alerts: BillingAlerts,
    @Inject(PAYMENTS) private readonly provider: PaymentProvider,
  ) {}

  register(effect: PaymentEffect): void {
    this.effects.push(effect);
  }

  async process(
    rawBody: Buffer,
    headers: Record<string, unknown>,
  ): Promise<'processed' | 'stored' | 'duplicate'> {
    if (this.provider.name === 'off') throw new AppError('not_found');
    const event = this.provider.parseWebhook(rawBody, headers);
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
}
