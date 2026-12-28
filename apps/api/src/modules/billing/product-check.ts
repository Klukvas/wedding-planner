/**
 * The setup check of the Creem products: each price we sell must point at a product that
 * charges the same amount, in the same currency and rhythm, is active and lives in the mode of
 * the configured key. Output is one line per product and never carries a key or a response body.
 */
import type { Features } from '@wp/config/features';
import {
  PLAN_SEED,
  type BillingInterval,
  type PlanKey,
  type PriceCurrency,
} from '@wp/config/plans';
import { productEnvName } from '@wp/db/seed';
import { modeVerdict, type PaymentMode } from '../../providers/payments/mode.js';
import { productObject } from './objects.js';

export interface SoldProduct {
  /** The setting that holds the product id. */
  name: string;
  planKey: PlanKey;
  currency: PriceCurrency;
  interval: BillingInterval;
  /** The seeded amount; the database row wins when it exists. */
  amountMinor: number;
}

/** The prices on sale and their settings; yearly ones only with annual billing on. */
export function soldProducts(features: Pick<Features, 'annualBilling'>): SoldProduct[] {
  return PLAN_SEED.flatMap((plan) =>
    plan.prices
      .filter((price) => price.interval !== 'year' || features.annualBilling)
      .map((price) => ({
        name: productEnvName(plan, price),
        planKey: plan.key,
        currency: price.currency,
        interval: price.interval,
        amountMinor: price.amountMinor,
      })),
  );
}

const BILLING_TYPE: Record<BillingInterval, string> = {
  once: 'onetime',
  month: 'recurring',
  year: 'recurring',
};
/** A one-time product may report no period at all. */
const BILLING_PERIOD: Record<BillingInterval, ReadonlySet<string | undefined>> = {
  once: new Set([undefined, 'once']),
  month: new Set(['every-month']),
  year: new Set(['every-year']),
};

/** The fields in which the provider's product differs from the price we sell. */
export function productMismatches(
  product: Record<string, unknown>,
  expected: Pick<SoldProduct, 'currency' | 'interval' | 'amountMinor'>,
  mode: PaymentMode,
): string[] {
  const parsed = productObject.safeParse(product);
  if (!parsed.success) return ['unreadable'];
  const found = parsed.data;
  const wrong: string[] = [];
  if (found.price !== expected.amountMinor) wrong.push('price');
  if (found.currency?.toUpperCase() !== expected.currency) wrong.push('currency');
  if (found.billing_type !== BILLING_TYPE[expected.interval]) wrong.push('billing_type');
  if (!BILLING_PERIOD[expected.interval].has(found.billing_period)) wrong.push('billing_period');
  if (found.status !== 'active') wrong.push('status');
  // Strict on purpose: a product of the other mode would let test cards buy real plans.
  if (modeVerdict(mode, product) !== 'ok') wrong.push('mode');
  return wrong;
}

export interface ProductCheck {
  products: readonly SoldProduct[];
  env: Record<string, string | undefined>;
  mode: PaymentMode;
  getProduct(productId: string): Promise<Record<string, unknown> | null>;
  /** The amount we charge for this price now. */
  amountOf(product: SoldProduct): number;
}

const refused = (error: unknown) => {
  const status = (error as { status?: unknown } | null)?.status;
  return status === 401 || status === 403;
};

/** Fails when any product differs, the key is refused, or no product is set at all. */
export async function checkProducts(
  check: ProductCheck,
): Promise<{ ok: boolean; lines: string[] }> {
  const lines: string[] = [];
  let ok = true;
  let checked = 0;
  for (const sold of check.products) {
    const productId = check.env[sold.name]?.trim();
    if (!productId) {
      lines.push(`skip ${sold.name} (not sold)`);
      continue;
    }
    checked += 1;
    let product: Record<string, unknown> | null;
    try {
      product = await check.getProduct(productId);
    } catch (error) {
      if (refused(error)) return { ok: false, lines: [...lines, 'FAIL the API key was refused'] };
      lines.push(`FAIL ${sold.name}: unavailable`);
      ok = false;
      continue;
    }
    const wrong = product
      ? productMismatches(product, { ...sold, amountMinor: check.amountOf(sold) }, check.mode)
      : ['not found'];
    lines.push(wrong.length ? `FAIL ${sold.name}: ${wrong.join(', ')}` : `ok ${sold.name}`);
    if (wrong.length) ok = false;
  }
  if (!checked) {
    lines.push('FAIL no product is set');
    ok = false;
  }
  return { ok, lines };
}
