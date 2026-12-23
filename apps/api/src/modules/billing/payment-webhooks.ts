import { Inject, Injectable } from '@nestjs/common';
import type { Db, Prisma } from '@wp/db';
import { DB } from '../../infra/tokens.js';
import {
  PAYMENTS,
  type PaymentProvider,
  type ProviderEvent,
} from '../../providers/payments/payments.js';

export type PaymentEffect = (event: ProviderEvent, tx: Prisma.TransactionClient) => Promise<void>;

/**
 * Verifies and records provider events. The event row and its effects commit together, so a
 * failed effect makes the provider deliver again. Without a registered effect the event is
 * kept with processedAt empty.
 */
@Injectable()
export class PaymentWebhooks {
  private readonly effects: PaymentEffect[] = [];

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(PAYMENTS) private readonly provider: PaymentProvider,
  ) {}

  register(effect: PaymentEffect): void {
    this.effects.push(effect);
  }

  async process(
    rawBody: Buffer,
    headers: Record<string, unknown>,
  ): Promise<'processed' | 'stored' | 'duplicate'> {
    const event = this.provider.parseWebhook(rawBody, headers);
    return this.db.$transaction(async (tx) => {
      const inserted = await tx.webhookEvent.createMany({
        data: {
          provider: this.provider.name,
          eventId: event.id,
          eventType: event.type,
          payload: event.object as Prisma.InputJsonValue,
          occurredAt: event.occurredAt,
          processedAt: this.effects.length > 0 ? new Date() : null,
        },
        skipDuplicates: true,
      });
      if (inserted.count === 0) return 'duplicate';
      for (const effect of this.effects) await effect(event, tx);
      return this.effects.length > 0 ? 'processed' : 'stored';
    });
  }
}
