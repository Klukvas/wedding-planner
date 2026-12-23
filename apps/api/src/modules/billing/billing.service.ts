/** Price lists, checkouts and the management of a subscription. State changes only by webhook. */
import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { PLAN_KEYS, type PlanKey, type PriceCurrency } from '@wp/config/plans';
import {
  STUDIO_PLAN_KEYS,
  type CheckoutDto,
  type PaymentDto,
  type PlanOfferDto,
  type PriceDto,
  type PricingDto,
  type StudioBillingDto,
  type SubscriptionDto,
  type WeddingBillingDto,
} from '@wp/core/contracts/billing';
import type { Locale } from '@wp/config/locales';
import { defaultPriceCurrency, isSubscriptionActive } from '@wp/core/entitlements';
import { AppError } from '@wp/core/errors';
import type { Db, Payment, PlanPrice, StudioSubscription, User } from '@wp/db';
import type { Redis } from 'ioredis';
import type { StudioContext, WeddingContext } from '../../access/types.js';
import type { AppConfig } from '../../config/env.js';
import { Plans } from '../../infra/plans.js';
import { RateLimiter } from '../../infra/rate-limiter.js';
import { CONFIG, DB, REDIS } from '../../infra/tokens.js';
import { lockWedding, transact, type Tx } from '../../infra/transaction.js';
import { fakeProductId } from '../../providers/payments/fake.js';
import { PAYMENTS, type PaymentProvider } from '../../providers/payments/payments.js';
import { lockStudioRow } from './effects.js';

/** A second click within this time opens the same payment page instead of a second one. */
const REUSE_SECONDS = 1800;
const PAYMENTS_SHOWN = 20;
/** A subscription in one of these states is being billed, whether or not it grants access. */
const BILLING = new Set(['past_due', 'unpaid', 'paused']);

const conflict = (reason: string, message: string) => new AppError('conflict', message, { reason });

const paymentDto = (payment: Payment): PaymentDto => ({
  requestId: payment.requestId,
  status: payment.status,
  planKey: payment.planKey,
  interval: payment.interval,
  currency: payment.currency,
  amountMinor: payment.amountMinor,
  createdAt: payment.createdAt.toISOString(),
  paidAt: payment.paidAt?.toISOString() ?? null,
  refundedAt: payment.refundedAt?.toISOString() ?? null,
});

const priceDto = ({ currency, interval, amountMinor }: PlanPrice): PriceDto => ({
  currency,
  interval,
  amountMinor,
});

const isActive = (sub: StudioSubscription, now = new Date()) =>
  isSubscriptionActive({ ...sub, planKey: sub.planKey as PlanKey }, now);

interface Purchase {
  price: PlanPrice;
  productId: string;
  buyer: User;
  weddingId?: string;
  studioId?: string;
  successPath: string;
}

@Injectable()
export class BillingService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CONFIG) private readonly config: AppConfig,
    @Inject(REDIS) private readonly redis: Redis,
    @Inject(PAYMENTS) private readonly provider: PaymentProvider,
    private readonly plans: Plans,
    private readonly limiter: RateLimiter,
  ) {}

  private productOf(price: PlanPrice): string | null {
    if (price.providerProductId) return price.providerProductId;
    return this.provider.name === 'fake'
      ? fakeProductId(price.planKey, price.currency, price.interval)
      : null;
  }

  /** What can be bought now: products the provider knows; yearly only with the flag. */
  private async soldPrices(): Promise<PlanPrice[]> {
    const prices = await this.db.planPrice.findMany({
      where: { plan: { isActive: true } },
      orderBy: [{ planKey: 'asc' }, { currency: 'asc' }, { interval: 'asc' }],
    });
    return prices.filter(
      (price) =>
        this.productOf(price) !== null &&
        (price.interval !== 'year' || this.config.features.annualBilling),
    );
  }

  private async offers(keys: readonly PlanKey[], prices: PlanPrice[]): Promise<PlanOfferDto[]> {
    return Promise.all(
      keys.map(async (key) => {
        const { limits, features } = await this.plans.get(key);
        return {
          key: key as PlanOfferDto['key'],
          audience: key.startsWith('studio_') ? ('studio' as const) : ('couple' as const),
          limits,
          features: { ...features },
          prices: prices.filter((p) => p.planKey === key).map(priceDto),
        };
      }),
    );
  }

  async pricing(prefer: {
    currency?: PriceCurrency;
    weddingCurrency?: PriceCurrency;
    locale?: Locale;
  }): Promise<PricingDto> {
    const prices = await this.soldPrices();
    const currencies = [...new Set(prices.map((p) => p.currency))];
    return {
      currency: defaultPriceCurrency(currencies, prefer),
      currencies,
      annualBilling: this.config.features.annualBilling,
      plans: await this.offers(PLAN_KEYS, prices),
    };
  }

  async weddingBilling(context: WeddingContext, locale: Locale): Promise<WeddingBillingDto> {
    const { wedding, facts } = context;
    const [plan, prices, payments] = await Promise.all([
      this.plans.forWedding(wedding.id),
      this.soldPrices(),
      // Receipts are the couple's business; the organiser only sees the plan.
      facts.membership?.role === 'couple'
        ? this.db.payment.findMany({
            where: { weddingId: wedding.id },
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            take: PAYMENTS_SHOWN,
          })
        : [],
    ]);
    const full = prices.filter((p) => p.planKey === 'couple_full');
    const unavailableReason =
      plan.source === 'purchase'
        ? ('already_purchased' as const)
        : plan.source === 'studio'
          ? ('covered_by_studio' as const)
          : null;
    return {
      plan: { key: plan.key, source: plan.source },
      currency: defaultPriceCurrency(
        full.map((p) => p.currency),
        { weddingCurrency: wedding.currency, locale },
      ),
      prices: full.map(priceDto),
      purchasable: unavailableReason === null,
      unavailableReason,
      payments: payments.map(paymentDto),
    };
  }

  private async limitCheckouts(userId: string): Promise<void> {
    await this.limiter.attempt([
      { key: `billing:${userId}`, windowSeconds: 3600, maxAttempts: 30 },
    ]);
  }

  async coupleCheckout(
    context: WeddingContext,
    user: User,
    wanted: PriceCurrency | undefined,
  ): Promise<CheckoutDto> {
    await this.limitCheckouts(user.id);
    const { wedding } = context;
    const prices = (await this.soldPrices()).filter(
      (p) => p.planKey === 'couple_full' && p.interval === 'once',
    );
    const currency =
      wanted ??
      defaultPriceCurrency(
        prices.map((p) => p.currency),
        { weddingCurrency: wedding.currency, locale: user.locale },
      );
    const price = prices.find((p) => p.currency === currency);
    if (!price) throw new AppError('not_configured', 'This price is not sold', { currency });
    return this.open(
      {
        price,
        productId: this.productOf(price)!,
        buyer: user,
        weddingId: wedding.id,
        successPath: `/app/w/${wedding.id}/billing`,
      },
      async (tx) => {
        await lockWedding(tx, wedding.id);
        const plan = await this.plans.forWedding(wedding.id, tx);
        if (plan.source === 'purchase') {
          throw conflict('already_purchased', 'The wedding already has the full plan');
        }
        if (plan.source === 'studio') {
          throw conflict('covered_by_studio', 'The organiser already provides the full plan');
        }
      },
    );
  }

  /** Records the purchase first, so its webhook can never arrive before it. */
  private async open(purchase: Purchase, check: (tx: Tx) => Promise<void>): Promise<CheckoutDto> {
    const { price, productId, buyer, weddingId, studioId } = purchase;
    const owner = weddingId ? { weddingId } : { studioId };
    const where = {
      ...owner,
      userId: buyer.id,
      provider: this.provider.name,
      providerProductId: productId,
      status: 'pending' as const,
      createdAt: { gt: new Date(Date.now() - REUSE_SECONDS * 1000) },
    };
    const requestId = randomUUID();
    const earlier = await transact(this.db, async (tx) => {
      await check(tx);
      const open = await tx.payment.findFirst({ where, orderBy: { createdAt: 'desc' } });
      if (open) return open;
      await tx.payment.create({
        data: {
          ...owner,
          userId: buyer.id,
          planKey: price.planKey,
          interval: price.interval,
          currency: price.currency,
          amountMinor: price.amountMinor,
          provider: this.provider.name,
          providerProductId: productId,
          requestId,
        },
      });
      return null;
    });
    if (earlier) {
      const url = await this.redis.get(`billing:url:${earlier.requestId}`);
      if (url) return { requestId: earlier.requestId, url };
      // The first request has not got its page yet, or it was lost.
      await this.db.payment.updateMany({
        where: { id: earlier.id, status: 'pending' },
        data: { status: 'failed' },
      });
      return this.open(purchase, check);
    }

    const success = new URL(purchase.successPath, this.config.webOrigin);
    success.searchParams.set('checkout', requestId);
    try {
      const session = await this.provider.createCheckout({
        requestId,
        planKey: price.planKey as PlanKey,
        productId,
        amountMinor: price.amountMinor,
        currency: price.currency,
        interval: price.interval,
        successUrl: success.toString(),
        customerEmail: buyer.email,
        metadata: {
          requestId,
          userId: buyer.id,
          ...(weddingId ? { weddingId } : { studioId: studioId! }),
        },
      });
      await this.db.payment.update({
        where: { requestId },
        data: { providerCheckoutId: session.checkoutId },
      });
      await this.redis.set(`billing:url:${requestId}`, session.url, 'EX', REUSE_SECONDS);
      return { requestId, url: session.url };
    } catch (error) {
      await this.db.payment.updateMany({
        where: { requestId, status: 'pending' },
        data: { status: 'failed' },
      });
      throw error;
    }
  }

  private subscriptions(studioId: string) {
    return this.db.studioSubscription.findMany({
      where: { studioId },
      orderBy: [{ lastProviderEventAt: 'desc' }, { createdAt: 'desc' }],
    });
  }

  async studioBilling(context: StudioContext, locale: Locale): Promise<StudioBillingDto> {
    const { studioId, role } = context;
    const [subscriptions, prices, usage, members, payments] = await Promise.all([
      this.subscriptions(studioId),
      this.soldPrices(),
      this.plans.studioUsage(studioId),
      this.db.studioMember.count({ where: { studioId } }),
      role === 'owner'
        ? this.db.payment.findMany({
            where: { studioId },
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            take: PAYMENTS_SHOWN,
          })
        : [],
    ]);
    const now = new Date();
    const shown = subscriptions.find((s) => isActive(s, now)) ?? subscriptions[0];
    const studioPrices = prices.filter((p) => p.planKey.startsWith('studio_'));
    return {
      subscription: shown ? this.subscriptionDto(shown, now) : null,
      plans: await this.offers(STUDIO_PLAN_KEYS, studioPrices),
      currency: defaultPriceCurrency([...new Set(studioPrices.map((p) => p.currency))], { locale }),
      annualBilling: this.config.features.annualBilling,
      usage: { activeWeddings: usage.total, members },
      portalAvailable: role === 'owner' && subscriptions.some((s) => s.providerCustomerId),
      payments: payments.map(paymentDto),
    };
  }

  private subscriptionDto(sub: StudioSubscription, now: Date): SubscriptionDto {
    return {
      planKey: sub.planKey as SubscriptionDto['planKey'],
      interval: sub.interval,
      currency: sub.currency,
      status: sub.status,
      active: isActive(sub, now),
      currentPeriodEnd: sub.currentPeriodEnd?.toISOString() ?? null,
      canceledAt: sub.canceledAt?.toISOString() ?? null,
    };
  }

  private async studioPrice(
    planKey: string,
    interval: 'month' | 'year',
    currency: PriceCurrency | undefined,
  ): Promise<PlanPrice> {
    const prices = (await this.soldPrices()).filter(
      (p) => p.planKey === planKey && p.interval === interval,
    );
    const chosen = defaultPriceCurrency(
      prices.map((p) => p.currency),
      { currency },
    );
    const price = prices.find((p) => p.currency === chosen);
    if (!price) throw new AppError('not_configured', 'This price is not sold', { planKey });
    return price;
  }

  async studioCheckout(
    { studioId }: StudioContext,
    user: User,
    input: { planKey: string; interval: 'month' | 'year'; currency?: PriceCurrency },
  ): Promise<CheckoutDto> {
    await this.limitCheckouts(user.id);
    if (input.interval === 'year' && !this.config.features.annualBilling) {
      throw new AppError('feature_unavailable', 'Yearly billing is not offered', {
        feature: 'annualBilling',
      });
    }
    const price = await this.studioPrice(input.planKey, input.interval, input.currency);
    return this.open(
      {
        price,
        productId: this.productOf(price)!,
        buyer: user,
        studioId,
        successPath: `/studio/billing?studio=${studioId}`,
      },
      async (tx) => {
        await lockStudioRow(tx, studioId);
        const now = new Date();
        const subscriptions = await tx.studioSubscription.findMany({ where: { studioId } });
        // One that is running out with its period may be replaced by a new one.
        const billed = subscriptions.some(
          (s) => s.status !== 'scheduled_cancel' && (BILLING.has(s.status) || isActive(s, now)),
        );
        if (billed) {
          throw conflict('already_subscribed', 'The studio already has a subscription');
        }
      },
    );
  }

  private async current(
    studioId: string,
    statuses: readonly string[],
  ): Promise<StudioSubscription> {
    const subscriptions = await this.subscriptions(studioId);
    const found = subscriptions.find(
      (s) => s.provider === this.provider.name && statuses.includes(s.status),
    );
    if (!found) throw new AppError('not_found', 'No running subscription');
    return found;
  }

  async changePlan(
    { studioId }: StudioContext,
    user: User,
    input: { planKey: string; interval: 'month' | 'year' },
  ): Promise<void> {
    await this.limitCheckouts(user.id);
    const sub = await this.current(studioId, ['active', 'trialing']);
    if (sub.planKey === input.planKey && sub.interval === input.interval) {
      throw conflict('same_plan', 'This is the current plan');
    }
    if (input.interval === 'year' && !this.config.features.annualBilling) {
      throw new AppError('feature_unavailable', 'Yearly billing is not offered', {
        feature: 'annualBilling',
      });
    }
    const price = await this.studioPrice(input.planKey, input.interval, sub.currency);
    if (price.currency !== sub.currency) {
      throw new AppError('not_configured', 'The plan is not sold in this currency');
    }
    await this.provider.changeSubscription(sub.providerSubscriptionId, this.productOf(price)!);
  }

  async cancel({ studioId }: StudioContext, user: User): Promise<void> {
    await this.limitCheckouts(user.id);
    const sub = await this.current(studioId, [
      'active',
      'trialing',
      'past_due',
      'unpaid',
      'paused',
    ]);
    await this.provider.cancelSubscription(sub.providerSubscriptionId);
  }

  async portal({ studioId }: StudioContext, user: User): Promise<{ url: string }> {
    await this.limitCheckouts(user.id);
    const sub = (await this.subscriptions(studioId)).find(
      (s) => s.provider === this.provider.name && s.providerCustomerId,
    );
    if (!sub?.providerCustomerId) throw new AppError('not_found', 'No customer at the provider');
    return { url: await this.provider.customerPortalUrl(sub.providerCustomerId) };
  }

  /** Whether the buyer of a purchase is this person; the development controls ask. */
  async ownsPurchase(requestId: string, userId: string): Promise<boolean> {
    return (await this.db.payment.count({ where: { requestId, userId } })) > 0;
  }

  /** Studio subdomains get their certificate on first use; only for names that exist. */
  async servesHost(host: string): Promise<boolean> {
    const suffix = `.${this.config.brand.domain}`;
    if (!host.endsWith(suffix)) return false;
    const subdomain = host.slice(0, -suffix.length);
    if (!/^[a-z0-9-]{1,63}$/.test(subdomain)) return false;
    return (await this.db.studio.count({ where: { subdomain } })) > 0;
  }
}
