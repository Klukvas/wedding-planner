import { Controller, Get, HttpCode, Inject, Post, Req, type RawBodyRequest } from '@nestjs/common';
import { AppError } from '@wp/core/errors';
import type { Request } from 'express';
import { z } from 'zod';
import { Authenticated, CurrentSession, Public, SkipCsrf } from '../../access/decorators.js';
import type { SessionContext } from '../../access/types.js';
import { ZodParams } from '../../common/zod.js';
import { FakePayments } from '../../providers/payments/fake.js';
import {
  PAYMENTS,
  type CheckoutRequest,
  type PaymentProvider,
} from '../../providers/payments/payments.js';
import { PaymentWebhooks } from './payment-webhooks.js';

const providerParams = z.object({ provider: z.enum(['fake', 'creem']) });
const checkoutParams = z.object({ checkoutId: z.string().regex(/^ch_fake_[0-9a-f-]{36}$/) });

@Controller('billing')
export class BillingController {
  constructor(
    private readonly webhooks: PaymentWebhooks,
    @Inject(PAYMENTS) private readonly payments: PaymentProvider,
  ) {}

  @Public()
  @SkipCsrf()
  @Post('webhooks/:provider')
  @HttpCode(200)
  async webhook(
    @ZodParams(providerParams) params: z.output<typeof providerParams>,
    @Req() request: RawBodyRequest<Request>,
  ) {
    if (params.provider !== this.payments.name || !request.rawBody) {
      throw new AppError('not_found');
    }
    return { status: await this.webhooks.process(request.rawBody, request.headers) };
  }

  /** The local checkout page: it exists only with the fake provider and only for its buyer. */
  private async ownCheckout(
    checkoutId: string,
    session: SessionContext,
  ): Promise<{ fake: FakePayments; checkout: CheckoutRequest }> {
    const fake = this.payments;
    if (!(fake instanceof FakePayments)) throw new AppError('not_found');
    const checkout = await fake.findCheckout(checkoutId);
    if (checkout.metadata.userId !== session.user.id) throw new AppError('not_found');
    return { fake, checkout };
  }

  @Authenticated()
  @Get('fake/checkouts/:checkoutId')
  async checkout(
    @ZodParams(checkoutParams) params: z.output<typeof checkoutParams>,
    @CurrentSession() session: SessionContext,
  ) {
    const { checkout } = await this.ownCheckout(params.checkoutId, session);
    const { planKey, amountMinor, currency, interval, successUrl } = checkout;
    return { planKey, amountMinor, currency, interval, successUrl };
  }

  @Authenticated()
  @Post('fake/checkouts/:checkoutId/complete')
  @HttpCode(200)
  async complete(
    @ZodParams(checkoutParams) params: z.output<typeof checkoutParams>,
    @CurrentSession() session: SessionContext,
  ) {
    const { fake, checkout } = await this.ownCheckout(params.checkoutId, session);
    const webhook = await fake.completeCheckout(params.checkoutId);
    const status = await this.webhooks.process(webhook.rawBody, webhook.headers);
    return { status, successUrl: checkout.successUrl };
  }
}
