import { Module } from '@nestjs/common';
import { BillingController } from './billing.controller.js';
import { PaymentWebhooks } from './payment-webhooks.js';

@Module({
  controllers: [BillingController],
  providers: [PaymentWebhooks],
  exports: [PaymentWebhooks],
})
export class BillingModule {}
