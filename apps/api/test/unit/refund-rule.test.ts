import { expect, it } from 'vitest';
import { judgeCharge, share } from '../../src/modules/billing/refund-rule.js';

it.each([
  ['refunded', 4797, 4797, 'refunded'],
  ['refunded', 4797, 5000, 'refunded'],
  ['refunded', 4797, 4796, 'partly'],
  ['partialRefund', 4797, 3900, 'partly'],
  ['paid', 4797, 1, 'partly'],
  ['paid', 4797, null, 'paid'],
  ['paid', 4797, 0, 'paid'],
  ['chargeback', 4797, 4797, 'disputed'],
  ['chargedBack', null, undefined, 'disputed'],
  ['chargeback', 4797, 1, 'disputed'],
  ['partialRefund', 4797, 4797, 'unknown'],
  ['paid', 4797, 4797, 'unknown'],
  ['refunded', 4797, null, 'unknown'],
  ['refunded', 4797, undefined, 'unknown'],
  ['refunded', 4797, 0, 'unknown'],
  ['refunded', 0, 0, 'unknown'],
  ['refunded', null, 3900, 'unknown'],
  ['refunded', 1.1, 2, 'unknown'],
  ['refunded', 1, Number.MAX_SAFE_INTEGER + 1, 'unknown'],
  ['refunded', '1', 1, 'unknown'],
  ['paid', 4797, -1, 'unknown'],
  ['new', 4797, 4797, 'unknown'],
  [undefined, 4797, 4797, 'unknown'],
])('judges %s with %s paid and %s returned as %s', (status, amount_paid, refunded_amount, kind) => {
  const verdict = judgeCharge({ status, amount_paid, refunded_amount });
  expect(verdict.kind).toBe(kind);
  if (kind === 'partly')
    expect(verdict).toMatchObject({ paid: amount_paid, returned: refunded_amount });
});

it('rounds only the displayed share down and caps it at what was charged', () => {
  expect(share(1000, 4413, 4797)).toBe(1087);
  expect(share(2206, 4413, 4797)).toBe(2397);
  expect(share(4413, 4413, 4797)).toBe(4797);
  expect(share(5000, 4413, 4797)).toBe(4797);
  expect(share(0, 4413, 4797)).toBe(0);
  expect(share(2 ** 40, 2 ** 41, 2 ** 31 - 1)).toBe(2 ** 30 - 1);
  expect(share(1000, 4400, 4797)).toBe(1090);
  expect(share(5000, 4400, 4797)).toBe(4797);
  expect(share(Number.MAX_SAFE_INTEGER - 1, Number.MAX_SAFE_INTEGER, 4797)).toBe(4796);
});
