import { describe, expect, it, vi } from 'vitest';
import {
  checkProducts,
  soldProducts,
  type ProductCheck,
} from '../../src/modules/billing/product-check.js';
import { CreemPayments } from '../../src/providers/payments/creem.js';

const FULL = 'CREEM_PRODUCT_COUPLE_FULL_USD_ONCE';
const START = 'CREEM_PRODUCT_STUDIO_START_USD_MONTH';
const START_YEAR = 'CREEM_PRODUCT_STUDIO_START_USD_YEAR';

const products = soldProducts({ annualBilling: false });
const seeded = (name: string) => products.find((p) => p.name === name)!;

/** A product as GET /products/{id} documents it, matching the seeded price under `name`. */
const remote = (name: string, change: Record<string, unknown> = {}) => {
  const sold = seeded(name);
  return {
    id: `prod_${name}`,
    price: sold.amountMinor,
    currency: sold.currency,
    billing_type: sold.interval === 'once' ? 'onetime' : 'recurring',
    billing_period: sold.interval === 'once' ? 'once' : `every-${sold.interval}`,
    status: 'active',
    mode: 'test',
    ...change,
  };
};

const run = (
  catalog: Record<string, Record<string, unknown> | null>,
  extra: Partial<ProductCheck> = {},
) =>
  checkProducts({
    products,
    env: { [FULL]: `prod_${FULL}`, [START]: `prod_${START}` },
    mode: 'test',
    getProduct: (id) => Promise.resolve(catalog[id] ?? null),
    amountOf: (sold) => sold.amountMinor,
    ...extra,
  });

describe('product names', () => {
  it('lists every seeded price, yearly ones only with annual billing', () => {
    const monthly = soldProducts({ annualBilling: false }).map((p) => p.name);
    const annual = soldProducts({ annualBilling: true }).map((p) => p.name);
    expect(monthly).toContain(FULL);
    expect(monthly).toContain(START);
    expect(monthly).not.toContain(START_YEAR);
    expect(annual).toContain(START_YEAR);
    expect(annual.filter((name) => name.endsWith('_YEAR')).length).toBeGreaterThan(0);
    expect([...monthly, ...annual].some((name) => /UAH|PLN/.test(name))).toBe(false);
  });
});

describe('product check', () => {
  const good = { [`prod_${FULL}`]: remote(FULL), [`prod_${START}`]: remote(START) };

  it('passes matching products and skips the unset ones', async () => {
    const { ok, lines } = await run(good);
    expect(ok).toBe(true);
    expect(lines).toContain(`ok ${FULL}`);
    expect(lines).toContain(`ok ${START}`);
    expect(lines).toContain('skip CREEM_PRODUCT_STUDIO_PRO_USD_MONTH (not sold)');
    expect(lines.some((line) => line.startsWith('FAIL'))).toBe(false);
  });

  it('accepts a one-time product without a period and in lower-case currency', async () => {
    const full = remote(FULL, { billing_period: undefined, currency: 'usd' });
    expect((await run({ ...good, [`prod_${FULL}`]: full })).ok).toBe(true);
  });

  it.each([
    ['price', { price: 3800 }],
    ['currency', { currency: 'EUR' }],
    ['billing_type', { billing_type: 'recurring' }],
    ['billing_period', { billing_period: 'every-month' }],
    ['status', { status: 'archived' }],
    ['mode', { mode: 'prod' }],
    ['mode', { mode: undefined }],
  ])('fails on a different %s', async (field, change) => {
    const { ok, lines } = await run({ ...good, [`prod_${FULL}`]: remote(FULL, change) });
    expect(ok).toBe(false);
    expect(lines).toContain(`FAIL ${FULL}: ${field}`);
    expect(lines).toContain(`ok ${START}`);
  });

  it('fails on a monthly product sold yearly and on a live product under a test key', async () => {
    const start = remote(START, { billing_period: 'every-year', mode: 'local' });
    const { lines } = await run({ ...good, [`prod_${START}`]: start });
    expect(lines).toContain(`FAIL ${START}: billing_period`);
    const live = await run(good, { mode: 'live' });
    expect(live.lines).toContain(`FAIL ${FULL}: mode`);
    const prod = { [`prod_${FULL}`]: remote(FULL, { mode: 'prod' }) };
    expect((await run(prod, { mode: 'live', env: { [FULL]: `prod_${FULL}` } })).ok).toBe(true);
  });

  it('compares with the amount in the database', async () => {
    const { lines } = await run(good, {
      amountOf: (sold) => (sold.name === FULL ? 4900 : sold.amountMinor),
    });
    expect(lines).toContain(`FAIL ${FULL}: price`);
  });

  it('fails on an unknown product, a provider error and an unreadable answer', async () => {
    const { ok, lines } = await run({ [`prod_${START}`]: { price: 1 } });
    expect(ok).toBe(false);
    expect(lines).toContain(`FAIL ${FULL}: not found`);
    expect(lines).toContain(`FAIL ${START}: unreadable`);
    const down = await run(good, { getProduct: () => Promise.reject(new Error('boom')) });
    expect(down.lines).toContain(`FAIL ${FULL}: unavailable`);
  });

  it('fails when no product is set', async () => {
    const { ok, lines } = await run(good, { env: {} });
    expect(ok).toBe(false);
    expect(lines.at(-1)).toBe('FAIL no product is set');
  });

  it.each([401, 403])('stops on a refused key (%i) and never prints it', async (status) => {
    const key = 'creem_test_do_not_print';
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response(JSON.stringify({ message: key }), { status }));
    const creem = new CreemPayments(
      { apiKey: key, webhookSecret: 'whsec', apiBase: 'http://127.0.0.1:9/v1' },
      fetcher,
    );
    const { ok, lines } = await run(good, {
      mode: creem.mode,
      getProduct: (id) => creem.getProduct(id),
    });
    expect(ok).toBe(false);
    expect(lines.at(-1)).toBe('FAIL the API key was refused');
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(lines.join('\n')).not.toContain(key);
  });
});
