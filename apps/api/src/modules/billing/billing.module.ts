import {
  Inject,
  Module,
  type MiddlewareConsumer,
  type NestModule,
  type OnModuleInit,
} from '@nestjs/common';
import { AppError } from '@wp/core/errors';
import type { Db } from '@wp/db';
import { DB } from '../../infra/tokens.js';
import { FakePayments, parseFakeProductId } from '../../providers/payments/fake.js';
import { PAYMENTS, type PaymentProvider } from '../../providers/payments/payments.js';
import { BillingAlerts } from './alerts.js';
import {
  BillingController,
  StudioBillingController,
  WeddingBillingController,
} from './billing.controller.js';
import { BillingService } from './billing.service.js';
import { PaymentEffects } from './effects.js';
import { PaymentWebhooks } from './payment-webhooks.js';
import { Reconciliation } from './reconcile.js';
import { SubscriptionRefunds } from './subscription-refunds.js';

@Module({
  controllers: [BillingController, WeddingBillingController, StudioBillingController],
  providers: [
    BillingAlerts,
    BillingService,
    PaymentEffects,
    PaymentWebhooks,
    Reconciliation,
    SubscriptionRefunds,
  ],
  exports: [PaymentWebhooks, Reconciliation],
})
export class BillingModule implements NestModule, OnModuleInit {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(PAYMENTS) private readonly payments: PaymentProvider,
    private readonly webhooks: PaymentWebhooks,
  ) {}

  configure(consumer: MiddlewareConsumer): void {
    // Hide the development routes even before authentication and body validation.
    if (this.payments.name === 'off') {
      consumer
        .apply(() => {
          throw new AppError('not_found');
        })
        .forRoutes('billing/fake/*path');
    }
  }

  onModuleInit(): void {
    // The fake has no server of its own: what it sends by itself is handed straight over.
    if (this.payments instanceof FakePayments) {
      this.payments.priceOf = async (productId) => {
        const where = parseFakeProductId(productId);
        return where && this.db.planPrice.findFirst({ where });
      };
      this.payments.onEvent((w) => this.webhooks.process(w.rawBody, w.headers));
    }
  }
}
