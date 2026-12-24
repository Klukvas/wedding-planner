import { Controller, Get, HttpCode, Inject, Post, Req, type RawBodyRequest } from '@nestjs/common';
import {
  changePlanSchema,
  coupleCheckoutSchema,
  fakeEventSchema,
  pricingQuerySchema,
  studioCheckoutSchema,
  type CheckoutDto,
  type PricingDto,
  type StudioBillingDto,
  type WeddingBillingDto,
} from '@wp/core/contracts/billing';
import { weddingParamsSchema } from '@wp/core/contracts/wedding';
import { AppError } from '@wp/core/errors';
import type { Request } from 'express';
import { z } from 'zod';
import {
  Authenticated,
  CurrentSession,
  CurrentStudio,
  CurrentWedding,
  Public,
  SkipCsrf,
  StudioAccess,
  WeddingAccess,
} from '../../access/decorators.js';
import type { SessionContext, StudioContext, WeddingContext } from '../../access/types.js';
import { ZodBody, ZodParams, ZodQuery } from '../../common/zod.js';
import type { AppConfig } from '../../config/env.js';
import { CONFIG } from '../../infra/tokens.js';
import { FakePayments } from '../../providers/payments/fake.js';
import { PAYMENTS, type PaymentProvider } from '../../providers/payments/payments.js';
import { BillingService } from './billing.service.js';
import { PaymentWebhooks } from './payment-webhooks.js';

const providerParams = z.object({ provider: z.enum(['fake', 'creem']) });
const checkoutParams = z.object({ checkoutId: z.string().regex(/^ch_fake_[0-9a-f-]{36}$/) });
const studioParams = z.object({ studioId: z.string() });
const hostQuery = z.object({ domain: z.string().min(1).max(253).toLowerCase() });

@Controller('billing')
export class BillingController {
  constructor(
    private readonly webhooks: PaymentWebhooks,
    private readonly billing: BillingService,
    @Inject(PAYMENTS) private readonly payments: PaymentProvider,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  @Public()
  @Get('prices')
  prices(
    @ZodQuery(pricingQuerySchema) query: z.output<typeof pricingQuerySchema>,
  ): Promise<PricingDto> {
    return this.billing.pricing(query);
  }

  /** The reverse proxy asks before it requests a certificate for a subdomain. */
  @Public()
  @Get('tls-check')
  async tlsCheck(@ZodQuery(hostQuery) { domain }: z.output<typeof hostQuery>) {
    if (!(await this.billing.servesHost(domain))) throw new AppError('not_found');
    return { ok: true };
  }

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

  private fake(): FakePayments {
    if (!(this.payments instanceof FakePayments)) throw new AppError('not_found');
    return this.payments;
  }

  /** The local checkout page: it exists only with the fake provider and only for its buyer. */
  private async ownCheckout(checkoutId: string, session: SessionContext) {
    const fake = this.fake();
    const checkout = await fake.findCheckout(checkoutId);
    const buyer = checkout.metadata.userId === session.user.id;
    if (!buyer && !(await this.billing.mayPay(checkout.requestId, session.user.id))) {
      throw new AppError('not_found');
    }
    return { fake, checkout };
  }

  @Authenticated()
  @Get('fake/checkouts/:checkoutId')
  async checkout(
    @ZodParams(checkoutParams) params: z.output<typeof checkoutParams>,
    @CurrentSession() session: SessionContext,
  ) {
    const { checkout } = await this.ownCheckout(params.checkoutId, session);
    const { requestId, planKey, amountMinor, currency, interval, successUrl } = checkout;
    return { requestId, planKey, amountMinor, currency, interval, successUrl };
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

  /**
   * Development only: makes the fake provider emit any signed event about an own purchase,
   * late, repeated or lost. Absent in production and with the real provider.
   */
  @Authenticated()
  @Post('fake/events')
  @HttpCode(200)
  async emit(
    @ZodBody(fakeEventSchema) body: z.output<typeof fakeEventSchema>,
    @CurrentSession() session: SessionContext,
  ) {
    if (this.config.isProduction) throw new AppError('not_found');
    const fake = this.fake();
    if (!(await this.billing.ownsPurchase(body.requestId, session.user.id))) {
      throw new AppError('not_found');
    }
    const { deliver, occurredAt, ...event } = body;
    const webhook = await fake.emit({
      ...event,
      occurredAt: occurredAt ? new Date(occurredAt) : undefined,
    });
    if (!deliver) return { status: 'lost' as const };
    return { status: await this.webhooks.process(webhook.rawBody, webhook.headers) };
  }
}

@Controller('weddings/:weddingId/billing')
export class WeddingBillingController {
  constructor(private readonly billing: BillingService) {}

  /** Also what the return page polls: the plan changes only when the webhook has arrived. */
  @WeddingAccess('billing', 'read')
  @Get()
  get(
    @ZodParams(weddingParamsSchema) _params: unknown,
    @CurrentWedding() context: WeddingContext,
    @CurrentSession() session: SessionContext,
  ): Promise<WeddingBillingDto> {
    return this.billing.weddingBilling(context, session.user.locale);
  }

  @WeddingAccess('billing', 'write')
  @Post('checkout')
  checkout(
    @ZodParams(weddingParamsSchema) _params: unknown,
    @CurrentWedding() context: WeddingContext,
    @CurrentSession() session: SessionContext,
    @ZodBody(coupleCheckoutSchema) body: z.output<typeof coupleCheckoutSchema>,
  ): Promise<CheckoutDto> {
    return this.billing.coupleCheckout(context, session.user, body);
  }
}

@Controller('studios/:studioId/billing')
export class StudioBillingController {
  constructor(private readonly billing: BillingService) {}

  @StudioAccess('member', 'billing', 'read')
  @Get()
  get(
    @ZodParams(studioParams) _params: unknown,
    @CurrentStudio() studio: StudioContext,
    @CurrentSession() session: SessionContext,
  ): Promise<StudioBillingDto> {
    return this.billing.studioBilling(studio, session.user.locale);
  }

  @StudioAccess('owner', 'billing', 'write')
  @Post('checkout')
  checkout(
    @ZodParams(studioParams) _params: unknown,
    @CurrentStudio() studio: StudioContext,
    @CurrentSession() session: SessionContext,
    @ZodBody(studioCheckoutSchema) body: z.output<typeof studioCheckoutSchema>,
  ): Promise<CheckoutDto> {
    return this.billing.studioCheckout(studio, session.user, body);
  }

  @StudioAccess('owner', 'billing', 'write')
  @Post('change-plan')
  @HttpCode(202)
  async changePlan(
    @ZodParams(studioParams) _params: unknown,
    @CurrentStudio() studio: StudioContext,
    @CurrentSession() session: SessionContext,
    @ZodBody(changePlanSchema) body: z.output<typeof changePlanSchema>,
  ) {
    await this.billing.changePlan(studio, session.user, body);
    return { status: 'requested' as const };
  }

  @StudioAccess('owner', 'billing', 'write')
  @Post('cancel')
  @HttpCode(202)
  async cancel(
    @ZodParams(studioParams) _params: unknown,
    @CurrentStudio() studio: StudioContext,
    @CurrentSession() session: SessionContext,
  ) {
    await this.billing.cancel(studio, session.user);
    return { status: 'requested' as const };
  }

  @StudioAccess('owner', 'billing', 'write')
  @Post('portal')
  @HttpCode(200)
  portal(
    @ZodParams(studioParams) _params: unknown,
    @CurrentStudio() studio: StudioContext,
    @CurrentSession() session: SessionContext,
  ): Promise<{ url: string }> {
    return this.billing.portal(studio, session.user);
  }
}
