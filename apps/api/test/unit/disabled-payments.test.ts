import { spawnSync } from 'node:child_process';
import { fromRoot } from '@wp/config/paths';
import { expect, it } from 'vitest';
import { DisabledPayments } from '../../src/providers/payments/disabled.js';
import type { PaymentProvider } from '../../src/providers/payments/payments.js';

it('refuses every provider operation even if called directly', async () => {
  const provider: PaymentProvider = new DisabledPayments();
  expect(provider.name).toBe('off');
  expect(() => provider.parseWebhook(Buffer.alloc(0), {})).toThrowError(
    expect.objectContaining({ code: 'not_found' }),
  );
  for (const call of [
    () =>
      provider.createCheckout({
        requestId: 'request',
        planKey: 'couple_full',
        productId: 'product',
        amountMinor: 3900,
        currency: 'USD',
        interval: 'once',
        successUrl: 'https://example.test',
        metadata: {},
      }),
    () => provider.cancelSubscription('sub'),
    () => provider.changeSubscription('sub', 'product'),
    () => provider.customerPortalUrl('customer'),
    () => provider.getSubscription('sub'),
    () => provider.cancelImmediately('sub'),
    () => provider.transactionPage({ customer_id: 'cust' }, 1),
    () => provider.getCheckout('checkout'),
    () => provider.listSubscriptions(),
    () => provider.transactionPage({ status: 'refunded' }, 1),
  ]) {
    await expect(call()).rejects.toMatchObject({
      code: 'feature_unavailable',
      details: { reason: 'sales_disabled' },
    });
  }
});

// Above the 10 s limit of the child, so a slow tsx start fails on its own message.
it('refuses the operator command before starting the worker', () => {
  const result = spawnSync(
    process.execPath,
    ['--import', 'tsx', fromRoot('apps/api/src/modules/billing/accept.cli.ts'), 'held'],
    {
      cwd: fromRoot('.'),
      env: {
        WP_SKIP_DOTENV: '1',
        TSX_TSCONFIG_PATH: fromRoot('apps/api/tsconfig.json'),
        PAYMENTS_DRIVER: 'off',
        DATABASE_URL: 'invalid',
        REDIS_URL: 'invalid',
      },
      encoding: 'utf8',
      timeout: 10000,
    },
  );
  expect(result.stderr).toContain('Cannot accept a payment while sales are disabled.');
  expect(result.status).toBe(1);
}, 20_000);
