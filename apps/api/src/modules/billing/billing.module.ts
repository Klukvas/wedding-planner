import { Inject, Module, type OnModuleInit } from '@nestjs/common';
import { FakePayments } from '../../providers/payments/fake.js';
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

@Module({
  controllers: [BillingController, WeddingBillingController, StudioBillingController],
  providers: [BillingAlerts, BillingService, PaymentEffects, PaymentWebhooks, Reconciliation],
  exports: [PaymentWebhooks, Reconciliation],
})
export class BillingModule implements OnModuleInit {
  constructor(
    @Inject(PAYMENTS) private readonly payments: PaymentProvider,
    private readonly webhooks: PaymentWebhooks,
  ) {}

  onModuleInit(): void {
    // The fake has no server of its own: what it sends by itself is handed straight over.
    if (this.payments instanceof FakePayments) {
      this.payments.onEvent((w) => this.webhooks.process(w.rawBody, w.headers));
    }
  }
}
