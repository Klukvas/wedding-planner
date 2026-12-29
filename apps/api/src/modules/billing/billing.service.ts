/** Price lists, checkouts and the management of a subscription. State changes only by webhook. */
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { Inject, Injectable } from '@nestjs/common';
import { isOffered, PLAN_KEYS, type PlanKey, type PriceCurrency } from '@wp/config/plans';
import {
  STUDIO_PLAN_KEYS,
  type CheckoutDto,
  type CheckoutOpenDetails,
  type PaymentDto,
  type PlanOfferDto,
  type PriceDto,
  type PricingDto,
  type RefundReason,
  type StudioBillingDto,
  type SubscriptionDto,
  type WeddingBillingDto,
} from '@wp/core/contracts/billing';
import type { Locale } from '@wp/config/locales';
import { defaultPriceCurrency } from '@wp/core/entitlements';
import { AppError } from '@wp/core/errors';
import type { Db, Payment, PlanPrice, StudioSubscription, User } from '@wp/db';
import type { Redis } from 'ioredis';
import type { StudioContext, WeddingContext } from '../../access/types.js';
import type { Logger } from '../../common/logger.js';
import type { AppConfig } from '../../config/env.js';
import { Plans } from '../../infra/plans.js';
import { RateLimiter } from '../../infra/rate-limiter.js';
import { CONFIG, DB, LOGGER, REDIS, REPORTER } from '../../infra/tokens.js';
import { lockWedding, transact, type Tx } from '../../infra/transaction.js';
import { fakeProductId } from '../../providers/payments/fake.js';
import { PAYMENTS, requireSales, type PaymentProvider } from '../../providers/payments/payments.js';
import type { ErrorReporter } from '../../providers/sentry.js';
import { CANCELLABLE, isBilled, lockStudioRow, subscriptionIsActive } from './effects.js';

/**
 * How long an open payment page counts: a second click gets the same one, another price is
 * refused. After that a new page replaces it, so an abandoned one blocks nobody.
 */
const REUSE_SECONDS = 1800;
/** A page that is not there after this long will not come: the provider call times out sooner. */
const CREATE_SECONDS = 25;
const POLL_MS = 100;
const PAYMENTS_SHOWN = 20;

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
  paid:
    payment.paidAmountMinor === null
      ? null
      : {
          amountMinor: payment.paidAmountMinor,
          currency: payment.paidCurrency ?? payment.currency,
        },
  refunded:
    payment.refundedAmountMinor === null
      ? null
      : {
          amountMinor: payment.refundedAmountMinor,
          currency: payment.paidCurrency ?? payment.currency,
        },
  refundDue:
    payment.status === 'paid' || payment.status === 'held'
      ? (payment.refundDue as RefundReason | null)
      : null,
});

const priceDto = ({ currency, interval, amountMinor }: PlanPrice): PriceDto => ({
  currency,
  interval,
  amountMinor,
});

interface Purchase {
  price: PlanPrice;
  productId: string;
  buyer: User;
  weddingId?: string;
  studioId?: string;
  successPath: string;
}

// Endings that never belong to a domain on the public internet (RFC 2606, RFC 6762).
const PRIVATE_ENDINGS = new Set(['localhost', 'test', 'example', 'invalid', 'local']);

/**
 * Whether `host` is www in front of the site's own domain. Only a registered name of two labels
 * (mirtelia.com) has one: a test stand on sslip.io has more labels, a local start ends in
 * localhost, and a name such as name.co.uk gets no www. Studio subdomains never reach here,
 * because www is a reserved subdomain.
 */
export function isWwwHost(host: string, domain: string): boolean {
  const labels = domain.toLowerCase().split('.');
  if (labels.length !== 2 || PRIVATE_ENDINGS.has(labels[1]!)) return false;
  if (!labels.every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) return false;
  return host === `www.${labels.join('.')}`;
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
    @Inject(LOGGER) private readonly logger: Logger,
    @Inject(REPORTER) private readonly reporter: ErrorReporter,
  ) {}

  /** A failing provider is not our error page: the caller is told to try again. */
  private providerDown(error: unknown): unknown {
    if (error instanceof AppError) return error;
    this.logger.error({ err: error }, 'The payment provider failed');
    this.reporter.capture(error);
    return new AppError('unavailable', 'The payment provider does not answer');
  }

  private async atProvider<T>(call: () => Promise<T>): Promise<T> {
    try {
      return await call();
    } catch (error) {
      throw this.providerDown(error);
    }
  }

  private get salesEnabled(): boolean {
    return this.provider.name !== 'off';
  }

  /**
   * The product a price is sold as. The stand-in provider always uses its own id, so a stored
   * Creem id left from an earlier setup does not follow a switch back to it.
   */
  private productOf(price: PlanPrice): string | null {
    if (this.provider.name === 'fake') {
      return fakeProductId(price.planKey, price.currency, price.interval);
    }
    return price.providerProductId ?? null;
  }

  /**
   * What can be bought now: seeded prices whose product the provider knows; yearly only with the
   * flag. Rows dropped from the seed stay readable for past payments but are not sold.
   */
  private async soldPrices(): Promise<PlanPrice[]> {
    if (!this.salesEnabled) return [];
    const prices = await this.db.planPrice.findMany({
      where: { plan: { isActive: true } },
      orderBy: [{ planKey: 'asc' }, { currency: 'asc' }, { interval: 'asc' }],
    });
    return prices.filter(
      (price) =>
        isOffered(price) &&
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

  /** `locale` is still accepted from older clients but no longer picks the currency. */
  async pricing({
    currency,
    weddingCurrency,
  }: {
    currency?: PriceCurrency;
    weddingCurrency?: PriceCurrency;
    locale?: Locale;
  }): Promise<PricingDto> {
    const prices = await this.soldPrices();
    const currencies = [...new Set(prices.map((p) => p.currency))];
    return {
      currency: defaultPriceCurrency(currencies, { currency, weddingCurrency }),
      currencies,
      salesEnabled: this.salesEnabled,
      annualBilling: this.salesEnabled && this.config.features.annualBilling,
      plans: await this.offers(PLAN_KEYS, prices),
    };
  }

  private async heldPayment(
    owner: { weddingId: string } | { studioId: string },
  ): Promise<PaymentDto | null> {
    const held = await this.db.payment.findFirst({
      where: { ...owner, status: 'held' },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });
    return held && paymentDto(held);
  }

  async weddingBilling(context: WeddingContext): Promise<WeddingBillingDto> {
    const { wedding, facts } = context;
    const couple = facts.membership?.role === 'couple';
    const [plan, prices, payments, heldPayment] = await Promise.all([
      this.plans.forWedding(wedding.id),
      this.soldPrices(),
      // Receipts are the couple's business; the organiser only sees the plan.
      couple
        ? this.db.payment.findMany({
            where: { weddingId: wedding.id },
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            take: PAYMENTS_SHOWN,
          })
        : [],
      couple ? this.heldPayment({ weddingId: wedding.id }) : null,
    ]);
    const full = prices.filter((p) => p.planKey === 'couple_full');
    let unavailableReason: WeddingBillingDto['unavailableReason'] = this.salesEnabled
      ? null
      : 'sales_disabled';
    if (plan.source === 'purchase') unavailableReason = 'already_purchased';
    if (plan.source === 'studio') unavailableReason = 'covered_by_studio';
    return {
      salesEnabled: this.salesEnabled,
      plan: { key: plan.key, source: plan.source },
      currency: defaultPriceCurrency(
        full.map((p) => p.currency),
        { weddingCurrency: wedding.currency },
      ),
      prices: full.map(priceDto),
      purchasable: unavailableReason === null,
      unavailableReason,
      payments: payments.map(paymentDto),
      heldPayment,
    };
  }

  private async checkSales(userId: string): Promise<void> {
    requireSales(this.provider.name);
    await this.limiter.attempt([
      { key: `billing:${userId}`, windowSeconds: 3600, maxAttempts: 30 },
    ]);
  }

  async coupleCheckout(
    context: WeddingContext,
    user: User,
    { currency: wanted, replace = false }: { currency?: PriceCurrency; replace?: boolean },
  ): Promise<CheckoutDto> {
    await this.checkSales(user.id);
    const { wedding } = context;
    const prices = (await this.soldPrices()).filter(
      (p) => p.planKey === 'couple_full' && p.interval === 'once',
    );
    const currency =
      wanted ??
      defaultPriceCurrency(
        prices.map((p) => p.currency),
        { weddingCurrency: wedding.currency },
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
      replace,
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

  /** One open payment page per wedding and per studio, however many ask at once. */
  private async open(
    purchase: Purchase,
    replace: boolean,
    check: (tx: Tx) => Promise<void>,
  ): Promise<CheckoutDto> {
    // Twice: the page another request was creating may never arrive.
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const claim = await this.claim(purchase, replace, check);
      if (claim.kind === 'create') return this.createPage(purchase, claim.requestId);
      if (claim.kind === 'other') throw await this.stillOpen(claim.open);
      const url = await this.pageOf(claim.requestId);
      if (url) return { requestId: claim.requestId, url };
      await this.giveUp(claim.requestId);
    }
    throw new AppError('unavailable', 'The payment page could not be opened');
  }

  /**
   * Under the owner's lock: takes the open purchase, or records a new one. It is recorded before
   * the provider is asked, so its webhook can never arrive before it.
   */
  private claim(purchase: Purchase, replace: boolean, check: (tx: Tx) => Promise<void>) {
    const { price, productId, buyer, weddingId, studioId } = purchase;
    const owner = weddingId ? { weddingId } : { studioId };
    return transact(this.db, async (tx) => {
      await check(tx);
      const open = await tx.payment.findFirst({ where: { ...owner, status: 'pending' } });
      if (open) {
        const age = Date.now() - open.createdAt.getTime();
        const stale =
          age >= REUSE_SECONDS * 1000 || (!open.providerCheckoutId && age >= CREATE_SECONDS * 1000);
        const chosen =
          open.provider === this.provider.name &&
          open.planKey === price.planKey &&
          open.interval === price.interval &&
          open.currency === price.currency;
        // A page showing a price we no longer ask is opened anew without a question.
        const current =
          open.providerProductId === productId && open.amountMinor === price.amountMinor;
        // Replacing means a new page, unless one is just being created: then wait for that.
        if (!stale && chosen && current && !(replace && open.providerCheckoutId)) {
          return { kind: 'reuse' as const, requestId: open.requestId };
        }
        if (!stale && !chosen && !replace) return { kind: 'other' as const, open };
        // Its page may still be paid; the webhook then records that payment too.
        await tx.payment.update({ where: { id: open.id }, data: { status: 'failed' } });
      }
      const requestId = randomUUID();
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
      return { kind: 'create' as const, requestId };
    });
  }

  private urlKey(requestId: string): string {
    return `billing:url:${requestId}`;
  }

  private async stillOpen(open: Payment): Promise<AppError> {
    const details: CheckoutOpenDetails = {
      reason: 'checkout_open',
      requestId: open.requestId,
      planKey: open.planKey,
      interval: open.interval,
      currency: open.currency,
      url: await this.redis.get(this.urlKey(open.requestId)),
      expiresAt: new Date(open.createdAt.getTime() + REUSE_SECONDS * 1000).toISOString(),
    };
    return new AppError('conflict', 'Another payment page is open', details);
  }

  /** The address of the open page, waiting while the request that opens it is still at it. */
  private async pageOf(requestId: string): Promise<string | null> {
    const until = Date.now() + CREATE_SECONDS * 1000;
    for (;;) {
      const url = await this.redis.get(this.urlKey(requestId));
      if (url) return url;
      const row = await this.db.payment.findUnique({ where: { requestId } });
      if (row?.status !== 'pending' || row.providerCheckoutId || Date.now() > until) {
        // The address may have arrived between the two reads.
        return this.redis.get(this.urlKey(requestId));
      }
      await sleep(POLL_MS);
    }
  }

  private async giveUp(requestId: string): Promise<void> {
    await this.db.payment.updateMany({
      where: { requestId, status: 'pending' },
      data: { status: 'failed' },
    });
  }

  private async createPage(purchase: Purchase, requestId: string): Promise<CheckoutDto> {
    const { price, productId, buyer, weddingId, studioId } = purchase;
    const success = new URL(purchase.successPath, this.config.webOrigin);
    success.searchParams.set('checkout', requestId);
    try {
      const session = await this.atProvider(() =>
        this.provider.createCheckout({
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
            // What was ordered, for the day our row is lost with a restored backup.
            planKey: price.planKey,
            interval: price.interval,
            currency: price.currency,
            amountMinor: String(price.amountMinor),
            ...(weddingId ? { weddingId } : { studioId: studioId! }),
          },
        }),
      );
      // The address first: a waiting request takes the checkout id as "the page is there".
      await this.redis.set(this.urlKey(requestId), session.url, 'EX', REUSE_SECONDS);
      await this.db.payment.update({
        where: { requestId },
        data: { providerCheckoutId: session.checkoutId },
      });
      return { requestId, url: session.url };
    } catch (error) {
      await this.giveUp(requestId);
      throw error;
    }
  }

  private subscriptions(studioId: string) {
    return this.db.studioSubscription.findMany({
      where: { studioId },
      orderBy: [{ lastProviderEventAt: 'desc' }, { createdAt: 'desc' }],
    });
  }

  async studioBilling(context: StudioContext): Promise<StudioBillingDto> {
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
    const running = subscriptions.filter(
      (s) => CANCELLABLE.has(s.status) || subscriptionIsActive(s, now),
    );
    const shown = running.find((s) => subscriptionIsActive(s, now)) ?? subscriptions[0];
    const studioPrices = prices.filter((p) => p.planKey.startsWith('studio_'));
    return {
      subscription: shown ? this.subscriptionDto(shown, now) : null,
      subscriptions: running.map((s) => this.subscriptionDto(s, now)),
      plans: await this.offers(STUDIO_PLAN_KEYS, studioPrices),
      currency: defaultPriceCurrency([...new Set(studioPrices.map((p) => p.currency))], {}),
      salesEnabled: this.salesEnabled,
      annualBilling: this.salesEnabled && this.config.features.annualBilling,
      usage: { activeWeddings: usage.total, members },
      portalAvailable:
        this.salesEnabled && role === 'owner' && subscriptions.some((s) => s.providerCustomerId),
      payments: payments.map(paymentDto),
      heldPayment: role === 'owner' ? await this.heldPayment({ studioId }) : null,
    };
  }

  private subscriptionDto(sub: StudioSubscription, now: Date): SubscriptionDto {
    return {
      planKey: sub.planKey as SubscriptionDto['planKey'],
      interval: sub.interval,
      currency: sub.currency,
      status: sub.status,
      active: subscriptionIsActive(sub, now),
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
    input: {
      planKey: string;
      interval: 'month' | 'year';
      currency?: PriceCurrency;
      replace?: boolean;
    },
  ): Promise<CheckoutDto> {
    await this.checkSales(user.id);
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
      input.replace ?? false,
      async (tx) => {
        await lockStudioRow(tx, studioId);
        const now = new Date();
        const subscriptions = await tx.studioSubscription.findMany({ where: { studioId } });
        // One that is running out with its period may be replaced by a new one.
        if (subscriptions.some((s) => isBilled(s, now))) {
          throw conflict('already_subscribed', 'The studio already has a subscription');
        }
      },
    );
  }

  private async running(studioId: string): Promise<StudioSubscription[]> {
    const subscriptions = await this.subscriptions(studioId);
    return subscriptions.filter(
      (s) => s.provider === this.provider.name && CANCELLABLE.has(s.status),
    );
  }

  async changePlan(
    { studioId }: StudioContext,
    user: User,
    input: { planKey: string; interval: 'month' | 'year' },
  ): Promise<void> {
    await this.checkSales(user.id);
    const running = await this.running(studioId);
    const [sub] = running.filter((s) => s.status === 'active' || s.status === 'trialing');
    if (!sub) throw new AppError('not_found', 'No running subscription');
    // Which one to move would be a guess.
    if (running.filter((s) => s.status !== 'incomplete' || s.paymentHeld).length > 1) {
      throw conflict('multiple_subscriptions', 'Cancel the surplus subscription first');
    }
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
    await this.atProvider(() =>
      this.provider.changeSubscription(sub.providerSubscriptionId, this.productOf(price)!),
    );
  }

  /** Ends every subscription that is charged, not only the one the cabinet leads with. */
  async cancel({ studioId }: StudioContext, user: User): Promise<void> {
    await this.checkSales(user.id);
    const running = await this.running(studioId);
    if (running.length === 0) throw new AppError('not_found', 'No running subscription');
    const results = await Promise.allSettled(
      running.map((s) => this.provider.cancelSubscription(s.providerSubscriptionId)),
    );
    // A first charge that never went through may be beyond cancelling; that hides nothing.
    const failed = results.find(
      (r, i) =>
        r.status === 'rejected' && (running[i]!.status !== 'incomplete' || running[i]!.paymentHeld),
    ) as PromiseRejectedResult | undefined;
    if (failed) throw this.providerDown(failed.reason);
  }

  async portal({ studioId }: StudioContext, user: User): Promise<{ url: string }> {
    await this.checkSales(user.id);
    const sub = (await this.subscriptions(studioId)).find(
      (s) => s.provider === this.provider.name && s.providerCustomerId,
    );
    if (!sub?.providerCustomerId) throw new AppError('not_found', 'No customer at the provider');
    const customer = sub.providerCustomerId;
    return { url: await this.atProvider(() => this.provider.customerPortalUrl(customer)) };
  }

  /** Whether the buyer of a purchase is this person; the development controls ask. */
  async ownsPurchase(requestId: string, userId: string): Promise<boolean> {
    return (await this.db.payment.count({ where: { requestId, userId } })) > 0;
  }

  /** Whether someone other than the buyer may pay on the open page: whoever could open it. */
  async mayPay(requestId: string, userId: string): Promise<boolean> {
    const couple = { members: { some: { userId, role: 'couple' as const } } };
    const owner = { members: { some: { userId, role: 'owner' as const } } };
    const found = await this.db.payment.count({
      where: { requestId, OR: [{ wedding: couple }, { studio: owner }] },
    });
    return found > 0;
  }

  /**
   * Studio subdomains get their certificate on first use; only for names that exist. So does the
   * www name of the site, which Caddy only redirects to the site itself.
   */
  async servesHost(host: string): Promise<boolean> {
    if (isWwwHost(host, this.config.brand.domain)) return true;
    const suffix = `.${this.config.brand.domain}`;
    if (!host.endsWith(suffix)) return false;
    const subdomain = host.slice(0, -suffix.length);
    if (!/^[a-z0-9-]{1,63}$/.test(subdomain)) return false;
    return (await this.db.studio.count({ where: { subdomain } })) > 0;
  }
}
