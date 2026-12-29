import { Inject, Injectable } from '@nestjs/common';
import { SUBSCRIPTION_STATUSES } from '@wp/core/entitlements';
import { Prisma, type Db } from '@wp/db';
import { z } from 'zod';
import { DB } from '../../infra/tokens.js';
import { readCharges } from '../../providers/payments/charges.js';
import { modeVerdict } from '../../providers/payments/mode.js';
import {
  PAYMENTS,
  providerId as id,
  type PaymentProvider,
} from '../../providers/payments/payments.js';
import { BillingAlerts } from './alerts.js';
import type { PaymentEffects } from './effects.js';
import { providerReference as reference, subscriptionObject } from './objects.js';

const minor = z.int().nonnegative().nullable();
const charge = z.object({
  id,
  customer: reference,
  status: z.string().regex(/\S/),
  amount_paid: minor,
  refunded_amount: minor,
});
const unpaid = new Set(['declined', 'canceled', 'void', 'uncollectible']);

// The snapshot can lag a refund. Only its identity is evidence, in either representation.
const snapshot = z.object({
  last_transaction_id: id.nullish(),
  last_transaction: z
    .union([
      id,
      z.object({
        id,
        subscription: reference.nullish(),
        customer: reference.nullish(),
      }),
    ])
    .nullish(),
});

function lastTransaction(
  current: Record<string, unknown>,
  subscription: string,
  customer: string | null,
) {
  const data = snapshot.safeParse(current).data;
  if (!data) return;
  const { last_transaction_id: last, last_transaction: expanded } = data;
  if (!expanded) return last ?? null;
  const other = typeof expanded === 'string' ? { id: expanded } : expanded;
  if (last && last !== other.id) return;
  if (other.subscription && other.subscription !== subscription) return;
  if (other.customer && other.customer !== customer) return;
  return other.id;
}

interface KnownCharges {
  subscriptions: ReadonlySet<string>;
  /** Transaction id → order id, both from the same one-time payment. */
  once: ReadonlyMap<string, string>;
}

export function judge(
  rows: Record<string, unknown>[],
  customer: string,
  subscription: string,
  purchase: string | null,
  current: Record<string, unknown> | null,
  storedOrder?: string | null,
  known?: KnownCharges,
) {
  const last = current && lastTransaction(current, subscription, customer);
  const purchaseOrder = id.safeParse(storedOrder).data;
  // A mislabeled charge can precede the purchase or renewal that identifies its order.
  const orders = new Set<string>();
  if (purchaseOrder) orders.add(purchaseOrder);
  for (const row of rows) {
    if (row.id !== purchase && reference.safeParse(row.subscription).data !== subscription)
      continue;
    const order = reference.safeParse(row.order).data;
    if (order) orders.add(order);
  }
  let foundLast = false;
  let found = false;
  let reason: string | undefined;
  const retained: { id: string; created: unknown }[] = [];
  for (const row of rows) {
    const sub = reference.safeParse(row.subscription).data;
    const order = reference.safeParse(row.order).data;
    const own = row.id === purchase;
    const latest = !!last && row.id === last;
    foundLast ||= latest;
    if (own && purchaseOrder && order && order !== purchaseOrder)
      reason = 'mismatched purchase order';

    // Only local records can identify another purchase. A provider label alone can hide a renewal.
    const shared = order && orders.has(order);
    if (shared && sub && sub !== subscription) {
      reason = 'mismatched charge on shared order';
      continue;
    }
    if (!own && !latest && !shared && sub !== subscription) {
      if (sub && known?.subscriptions.has(sub)) continue;
      if (
        row.subscription == null &&
        row.type === 'payment' &&
        order &&
        typeof row.id === 'string' &&
        known?.once.get(row.id) === order
      )
        continue;
    }
    const item = charge.safeParse(row).data;
    if (!item || item.customer !== customer || (!sub && row.subscription != null)) {
      reason = 'unreadable or mismatched charge';
      continue;
    }
    const { amount_paid: paid, refunded_amount: refunded, status } = item;
    const empty = !paid && unpaid.has(status);
    const returned = !!paid && status === 'refunded' && refunded !== null && refunded >= paid;
    if (sub !== subscription) {
      if (!own && !latest && (empty || returned)) continue;
      reason = shared ? 'mismatched charge on shared order' : 'mismatched or unknown charge';
      continue;
    }
    found ||= own;
    if (returned || (!own && empty)) continue;
    if (!paid || (status === 'refunded' && refunded === null)) reason = 'unconfirmed payment';
    else if (paid > (refunded ?? 0)) retained.push({ id: item.id, created: row.created_at });
    else reason = 'unconfirmed refund';
  }
  if (!found) reason ??= 'missing purchase';
  if (current && !foundLast) reason ??= 'unknown or missing last transaction';
  if (reason) return { kind: 'unknown', reason, retained } as const;
  return { kind: retained.length ? 'money remains' : 'returned', retained } as const;
}

const subscriptionAnswer = subscriptionObject.extend({
  status: z.enum(SUBSCRIPTION_STATUSES),
  updated_at: z.iso.datetime({ offset: true }),
});
type Answer = z.output<typeof subscriptionAnswer>;

interface Candidate {
  payment: string;
  purchase: string | null;
  purchaseOrder: string | null;
  refundedAt: Date | null;
  subscription: string;
  customer: string | null;
  ended: boolean;
}

@Injectable()
export class SubscriptionRefunds {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(PAYMENTS) private readonly provider: PaymentProvider,
    private readonly alerts: BillingAlerts,
  ) {}

  private answer(raw: Record<string, unknown>, { subscription, customer }: Candidate) {
    const data = subscriptionAnswer.parse(raw);
    const mode = this.provider.mode;
    if (!mode || modeVerdict(mode, raw) !== 'ok') throw new Error('Wrong subscription mode');
    if (data.id !== subscription || data.customer !== customer)
      throw new Error('Wrong subscription');
    // A renewal can land during cancellation. Only contradictions in the reply itself matter.
    if (data.status === 'canceled' && lastTransaction(raw, subscription, customer) === undefined)
      throw new Error('Contradictory last transaction');
    return data;
  }

  private async knownCharges(
    customer: string,
    charges: Record<string, unknown>[],
  ): Promise<KnownCharges> {
    const provider = this.provider.name;
    const orders = charges.flatMap((row) =>
      row.subscription == null && row.type === 'payment'
        ? (reference.safeParse(row.order).data ?? [])
        : [],
    );
    const subscriptions = await this.db.studioSubscription.findMany({
      where: { provider, providerCustomerId: customer },
      select: { providerSubscriptionId: true },
    });
    const payments = orders.length
      ? await this.db.payment.findMany({
          where: { provider, interval: 'once', providerPaymentId: { in: orders } },
          select: { providerPaymentId: true, providerTransactionId: true },
        })
      : [];
    return {
      subscriptions: new Set(subscriptions.map((row) => row.providerSubscriptionId)),
      once: new Map(
        payments.flatMap(({ providerTransactionId, providerPaymentId }) =>
          providerTransactionId && providerPaymentId
            ? [[providerTransactionId, providerPaymentId] as const]
            : [],
        ),
      ),
    };
  }

  // Join on owner and provider too. A stale or foreign link must never trigger cancellation.
  private candidates(filter: Prisma.Sql) {
    return this.db.$queryRaw<Candidate[]>`
      SELECT p.id AS payment, p."providerTransactionId" AS purchase,
             p."providerPaymentId" AS "purchaseOrder", p."refundedAt",
             s."providerSubscriptionId" AS subscription, s."providerCustomerId" AS customer,
             s.status = 'canceled' AS ended
      FROM "Payment" p JOIN "StudioSubscription" s
        ON s."purchaseRequestId" = p."requestId" AND s."studioId" = p."studioId" AND s.provider = p.provider
      WHERE p.provider = ${this.provider.name} AND p.status = 'refunded'
        AND (p."refundDue" IS NULL OR p."refundDue" = 'duplicate') AND (${filter})`;
  }

  async afterRefund(effects: PaymentEffects, id: string) {
    const rows = await this.candidates(Prisma.sql`p.id = ${id} AND s.status <> 'canceled'`);
    for (const row of rows) await this.settle(effects, row);
  }

  async daily(effects: PaymentEffects, now: Date) {
    // A concurrent charge can appear late, even after a crash following cancellation.
    const since = new Date(now.getTime() - 30 * 86_400_000);
    const rows = await this.candidates(Prisma.sql`
      s.status <> 'canceled' OR
      GREATEST(p."refundedAt", s."canceledAt", s."currentPeriodEnd") >= ${since}`);
    const failures: unknown[] = [];
    for (const row of rows) {
      try {
        await this.settle(effects, row);
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length) throw new AggregateError(failures, 'Failed to settle refunded purchases');
  }

  private async cancel(row: Candidate) {
    const { subscription } = row;
    // Two checks can reach cancellation together. A lost reply can also hide a successful POST.
    try {
      const answer = this.answer(await this.provider.cancelImmediately(subscription), row);
      if (answer.status === 'canceled') return answer;
    } catch (error) {
      this.alerts.logFailure(
        error,
        `Could not verify the cancellation reply for subscription ${subscription}`,
      );
      // Confirm with a separate read below.
    }
    const state = this.answer(await this.provider.getSubscription(subscription), row);
    if (state.status !== 'canceled') throw new Error('Cancellation unconfirmed');
    return state;
  }

  private apply(effects: PaymentEffects, data: Answer) {
    // A search started during cancellation is older than this confirmation.
    const at = new Date();
    return this.alerts.transaction((tx, alert, defer) =>
      effects.subscriptionChanged(data, data.status, at, tx, alert, defer, { authoritative: true }),
    );
  }

  private async recheck(row: Candidate, current: Answer) {
    // A renewal can land while we page through the customer's transactions.
    const { subscription, customer } = row;
    const latest = this.answer(await this.provider.getSubscription(subscription), row);
    if (latest.status === 'canceled') return latest;
    const last = lastTransaction(latest, subscription, customer);
    if (!last) throw new Error('Unknown last transaction');
    if (
      latest.updated_at === current.updated_at &&
      last === lastTransaction(current, subscription, customer)
    )
      return latest;
  }

  private async settle(effects: PaymentEffects, row: Candidate) {
    const { payment, purchase, subscription, refundedAt } = row;
    const prefix = `Refunded payment ${payment}, subscription ${subscription}: `;
    const unknown = (detail: string) => this.alerts.tell(`unknown:${payment}`, prefix + detail);
    let customer: string;
    let current = null;
    let charges: Record<string, unknown>[];
    try {
      customer = id.parse(row.customer);
      id.parse(subscription);
      if (!row.ended) current = this.answer(await this.provider.getSubscription(subscription), row);
    } catch (error) {
      this.alerts.logFailure(error, `Could not read subscription ${subscription}`);
      return unknown('unknown subscription');
    }
    if (current) {
      if (current.status === 'canceled') return this.apply(effects, current);
      // A plan change can precede its charge in the provider's search.
      if (Date.now() - Date.parse(current.updated_at) < 600_000) return;
    }
    try {
      charges = await readCharges(this.provider, { customer_id: customer });
    } catch (error) {
      this.alerts.logFailure(error, `Could not read the charges for subscription ${subscription}`);
      return unknown('unknown charges');
    }
    const known = await this.knownCharges(customer, charges);
    const result = judge(
      charges,
      customer,
      subscription,
      purchase,
      current,
      row.purchaseOrder,
      known,
    );
    // One unreadable charge must not hide another that needs to be given back.
    if (row.ended && !refundedAt && result.retained.length) return unknown('unknown refund time');
    if (row.ended && refundedAt) {
      for (const { id, created } of result.retained) {
        const time = z.int().nonnegative().safeParse(created).data;
        if (time === undefined) await unknown('unknown charge time');
        else if (time > refundedAt.getTime())
          await this.alerts.tell(
            `charge:${payment}:${id}`,
            `Subscription ${subscription} ended after a full refund but transaction ${id} was taken: give it back`,
          );
      }
    }
    if (result.kind === 'unknown') return unknown(result.reason);
    if (!current || result.kind === 'money remains') return;

    let latest;
    try {
      latest = await this.recheck(row, current);
    } catch (error) {
      this.alerts.logFailure(error, `Could not recheck subscription ${subscription}`);
      return unknown('unknown subscription');
    }
    if (!latest) return;
    if (latest.status === 'canceled') return this.apply(effects, latest);

    let confirmed;
    try {
      confirmed = await this.cancel(row);
    } catch (error) {
      this.alerts.logFailure(
        error,
        `Could not confirm cancellation for subscription ${subscription}`,
      );
      return this.alerts.tell(
        `cancel:${payment}`,
        prefix + 'immediate cancellation unconfirmed, cancel it by hand',
      );
    }
    return this.apply(effects, confirmed);
  }
}
