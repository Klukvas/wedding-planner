import { describe, expect, it } from 'vitest';
import { reversalObject } from '../../src/modules/billing/objects.js';
import {
  chargeOf,
  judgeRefund,
  refundShare,
  share,
  type RefundFacts,
} from '../../src/modules/billing/refund-rule.js';

// Charged $47.97 (price 39 plus tax); the buyer paid 44.13 in EUR.
const usd = {
  currency: 'USD' as const,
  amountMinor: 3900,
  paidCurrency: 'USD',
  paidAmountMinor: 4797,
  refundedAmountMinor: null,
};
const eur = { id: 'tran_1', order: 'ord_1', currency: 'EUR', amount: 3590, amount_paid: 4413 };

const judge = (
  refund: Record<string, unknown>,
  payment: Partial<RefundFacts['payment']> = {},
  counted?: boolean,
  earlier?: number[],
) =>
  judgeRefund({
    payment: { ...usd, ...payment },
    refund: reversalObject.parse(refund),
    counted,
    earlier,
  });

describe('share', () => {
  it('converts whole numbers and rounds down', () => {
    expect(share(1000, 4413, 4797)).toBe(1087); // 1087.03
    expect(share(2206, 4413, 4797)).toBe(2397); // 2397.95
    expect(share(4413, 4413, 4797)).toBe(4797);
    expect(share(5000, 4413, 4797)).toBe(4797);
    expect(share(0, 4413, 4797)).toBe(0);
    // Far beyond what a double holds exactly.
    expect(share(2 ** 40, 2 ** 41, 2 ** 31 - 1)).toBe(2 ** 30 - 1);
  });
});

describe('refund rule', () => {
  describe('the transaction states its running total', () => {
    it('is partial below the amount paid and stores the converted share', () => {
      const verdict = judge({
        id: 'ref_2',
        refund_amount: 1000,
        refund_currency: 'EUR',
        transaction: { ...eur, status: 'partialRefund', refunded_amount: 2206 },
      });
      expect(verdict).toEqual({ rule: 'total', full: false, refunded: 2397 });
    });

    it('is full once the total reaches the amount paid', () => {
      const verdict = judge({
        id: 'ref_3',
        refund_amount: 2207,
        transaction: { ...eur, status: 'succeeded', refunded_amount: 4413 },
      });
      expect(verdict).toEqual({ rule: 'total', full: true, refunded: 4797 });
    });

    it('ignores an older, smaller total and a repeat', () => {
      const later = { refundedAmountMinor: 2397 };
      const older = { transaction: { ...eur, refunded_amount: 1000 } };
      expect(judge(older, later)).toEqual({ rule: 'total', full: false, refunded: 2397 });
      const again = { id: 'ref_2', transaction: { ...eur, refunded_amount: 2206 } };
      expect(judge(again, later, true)).toEqual({ rule: 'total', full: false, refunded: 2397 });
    });

    it('never compares with the price before tax', () => {
      const verdict = judge({
        transaction: { ...eur, amount_paid: undefined, refunded_amount: 3590 },
      });
      expect(verdict).toEqual({ rule: 'incomparable', full: false, refunded: 0 });
    });
  });

  describe('the refund is compared with the amount paid', () => {
    const refund = (amount: number, id: string | null = 'ref_1') => ({
      id: id ?? undefined,
      refund_amount: amount,
      refund_currency: 'EUR',
      transaction: eur,
    });

    it('is full when it reaches the amount paid by itself', () => {
      expect(judge(refund(4413))).toEqual({ rule: 'refund', full: true, refunded: 4797 });
      expect(judge(refund(4413, null))).toMatchObject({ full: true, refunded: 4797 });
    });

    it('adds up partial refunds that have an id', () => {
      const first = judge(refund(2206));
      expect(first).toEqual({ rule: 'refund', full: false, refunded: 2397 });
      // 2397 + 2399 falls 1 short only through rounding down: full, and all of it went back.
      const second = judge(refund(2207, 'ref_2'), { refundedAmountMinor: first.refunded }, false, [
        first.refunded,
      ]);
      expect(second).toEqual({ rule: 'refund', full: true, refunded: 4797 });
    });

    it('leaves rounding to each converted share that was added up', () => {
      // 333 + 333 + 334 of 1000 EUR for $39: 1298 + 1298 + 1302 = 3898.
      const thirds = { currency: 'USD' as const, amountMinor: 3900, paidAmountMinor: 3900 };
      const transaction = { id: 'tran_1', order: 'ord_1', currency: 'EUR', amount_paid: 1000 };
      const last = { id: 'ref_3', refund_amount: 334, refund_currency: 'EUR', transaction };
      const after = { ...thirds, refundedAmountMinor: 2596 };
      const shares = [1298, 1298];
      expect(judge(last, after, false, shares)).toEqual({
        rule: 'refund',
        full: true,
        refunded: 3900,
      });
      // The slack grows with the shares, not beyond them.
      const short = { ...after, refundedAmountMinor: 2594 };
      expect(judge(last, short, false, [1298, 1296])).toEqual({
        rule: 'refund',
        full: false,
        refunded: 3896,
      });
    });

    it('does not take a gap larger than rounding for a full refund', () => {
      const verdict = judge(refund(2205, 'ref_2'), { refundedAmountMinor: 2397 }, false, [2397]);
      expect(verdict).toEqual({ rule: 'refund', full: false, refunded: 4793 });
    });

    it('allows no slack when nothing was converted', () => {
      const same = { ...refund(2000, 'ref_2'), refund_currency: 'USD' };
      const verdict = judge(
        { ...same, transaction: { ...eur, currency: 'USD', amount_paid: 4797 } },
        { refundedAmountMinor: 2796 },
        false,
        [2796],
      );
      expect(verdict).toEqual({ rule: 'refund', full: false, refunded: 4796 });
    });

    it('gives the same sum for a resent copy, however often it comes', () => {
      const verdict = judge(refund(2206), { refundedAmountMinor: 2397 }, true);
      expect(verdict).toEqual({ rule: 'refund', full: false, refunded: 2397 });
      expect(judge(refund(2206), { refundedAmountMinor: 2397 }, true, [])).toEqual(verdict);
    });

    it('adds a resent copy whose first copy changed nothing to the other refunds', () => {
      // ref_1 stored 2397; the first copy of ref_2 found no purchase, so only its resent copy counts.
      const verdict = judge(refund(2207, 'ref_2'), { refundedAmountMinor: 2397 }, true, [2397]);
      expect(verdict).toEqual({ rule: 'refund', full: true, refunded: 4797 });
    });

    it('judges a refund without an id alone', () => {
      const verdict = judge(refund(2206, null), { refundedAmountMinor: 2000 });
      expect(verdict).toEqual({ rule: 'refund', full: false, refunded: 2397 });
      const smaller = judge(refund(1000, null), { refundedAmountMinor: 2397 });
      expect(smaller).toEqual({ rule: 'refund', full: false, refunded: 2397 });
    });

    it('takes a refund of unknown currency as the transaction currency', () => {
      const verdict = judge({ id: 'ref_1', refund_amount: 4413, transaction: eur });
      expect(verdict).toEqual({ rule: 'refund', full: true, refunded: 4797 });
    });

    it('does not compare amounts in two different currencies', () => {
      const verdict = judge({ ...refund(4413), refund_currency: 'PLN' });
      expect(verdict).toEqual({ rule: 'incomparable', full: false, refunded: 0 });
    });
  });

  describe('a stored sum that no counted refund explains', () => {
    // Reconciliation stored $20 of $39 from the transaction's running total; the late webhook
    // of that very refund then states no total.
    const reconciled = { paidAmountMinor: 3900, refundedAmountMinor: 2000 };
    const late = { id: 'ref_1', refund_amount: 2000, refund_currency: 'USD' };

    it.each([
      ['a transaction given as its id', 'tran_1', 'ours'],
      [
        'a transaction with no running total',
        { id: 'tran_1', order: 'ord_1', currency: 'USD', amount_paid: 3900 },
        'refund',
      ],
    ])('is not added to with %s', (_, transaction, rule) => {
      // It may be another $20 refund: that would make all of it, so the operator should look.
      expect(judge({ ...late, transaction }, reconciled, false, [])).toEqual({
        rule,
        full: false,
        refunded: 2000,
        doubtful: true,
      });
    });

    describe('when the next refund would reach the amount paid with it', () => {
      const second = { id: 'ref_2', refund_amount: 1900, refund_currency: 'USD' };
      const paidOnly = { id: 'tran_1', order: 'ord_1', currency: 'USD', amount_paid: 3900 };

      it.each([
        ['a transaction given as its id', 'tran_1', 'ours'],
        ['a transaction with no running total', paidOnly, 'refund'],
      ])('keeps the plan and is doubtful with %s', (_, transaction, rule) => {
        expect(judge({ ...second, transaction }, reconciled, false, [])).toEqual({
          rule,
          full: false,
          refunded: 2000,
          doubtful: true,
        });
      });

      it('is not doubtful once the transaction says partialRefund', () => {
        const transaction = { ...paidOnly, status: 'partialRefund' };
        expect(judge({ ...second, transaction }, reconciled, false, [])).toEqual({
          rule: 'refund',
          full: false,
          refunded: 2000,
        });
      });

      it('is not doubtful about a resent copy whose share the stored sum holds', () => {
        expect(judge({ ...second, transaction: 'tran_1' }, reconciled, true, [])).toEqual({
          rule: 'ours',
          full: false,
          refunded: 2000,
        });
        expect(judge({ ...second, transaction: paidOnly }, reconciled, true, [])).toEqual({
          rule: 'refund',
          full: false,
          refunded: 2000,
        });
      });

      it.each([
        ['a transaction given as its id', 'tran_1', 'ours'],
        ['a transaction with no running total', paidOnly, 'refund'],
      ])(
        'is still doubtful about a resent copy larger than the stored sum with %s',
        (_, transaction, rule) => {
          // No event of it can have stored $25 when only $20 is stored.
          const larger = { ...second, refund_amount: 2500, transaction };
          expect(judge(larger, reconciled, true, [])).toEqual({
            rule,
            full: false,
            refunded: 2500,
            doubtful: true,
          });
        },
      );

      it('is not doubtful while the sum stays below the amount paid', () => {
        const small = { ...second, refund_amount: 1000, transaction: 'tran_1' };
        expect(judge(small, reconciled, false, [])).toEqual({
          rule: 'ours',
          full: false,
          refunded: 2000,
        });
      });
    });

    it('still lets counted refunds that reach the amount paid take the plan', () => {
      const second = { id: 'ref_2', refund_amount: 1900, refund_currency: 'USD' };
      expect(judge({ ...second, transaction: 'tran_1' }, reconciled, false, [2000])).toEqual({
        rule: 'ours',
        full: true,
        refunded: 3900,
      });
    });
  });

  describe('the share of one refund', () => {
    it('is converted through the amount paid, or taken as it is in our currency', () => {
      const of = (refund: Record<string, unknown>) =>
        refundShare(usd, reversalObject.parse(refund));
      expect(of({ refund_amount: 1000, refund_currency: 'EUR', transaction: eur })).toBe(1087);
      expect(of({ refund_amount: 2000, refund_currency: 'USD', transaction: 'tran_1' })).toBe(2000);
      expect(of({ refund_amount: 9000, refund_currency: 'USD' })).toBe(4797);
      expect(of({ refund_amount: 1000, refund_currency: 'EUR' })).toBeUndefined();
      expect(of({ refund_amount: 1000 })).toBeUndefined();
    });

    it('counts a refund that states only the running total by that total', () => {
      const of = (refund: Record<string, unknown>) =>
        refundShare(usd, reversalObject.parse(refund));
      expect(of({ id: 'ref_1', transaction: { ...eur, refunded_amount: 1000 } })).toBe(1087);
      // A total without the amount paid cannot be converted.
      const unpaid = { ...eur, amount_paid: undefined, refunded_amount: 1000 };
      expect(of({ id: 'ref_1', transaction: unpaid })).toBeUndefined();
    });
  });

  describe('only the transaction status is known', () => {
    it('takes refunded as full', () => {
      const verdict = judge({ transaction: { id: 'tran_1', status: 'refunded' } });
      expect(verdict).toEqual({ rule: 'status', full: true, refunded: 4797 });
    });

    it('takes partialRefund as partial and changes nothing', () => {
      const verdict = judge(
        { transaction: { id: 'tran_1', status: 'partialRefund' } },
        { refundedAmountMinor: 100 },
      );
      expect(verdict).toEqual({ rule: 'partial', full: false, refunded: 100 });
    });
  });

  describe('the refund is compared with our own sum', () => {
    it('compares a refund in the currency we charged', () => {
      const verdict = judge({ id: 'ref_1', refund_amount: 4797, refund_currency: 'usd' });
      expect(verdict).toEqual({ rule: 'ours', full: true, refunded: 4797 });
    });

    it('adds up partial refunds that have an id', () => {
      const one = { id: 'ref_1', refund_amount: 2000, refund_currency: 'USD' };
      expect(judge(one)).toEqual({ rule: 'ours', full: false, refunded: 2000 });
      const two = { ...one, id: 'ref_2', refund_amount: 2797 };
      expect(judge(two, { refundedAmountMinor: 2000 }, false, [2000])).toEqual({
        rule: 'ours',
        full: true,
        refunded: 4797,
      });
    });

    it('judges a refund without an id alone, and a resent copy without itself', () => {
      const bare = { refund_amount: 2000, refund_currency: 'USD' };
      expect(judge(bare, { refundedAmountMinor: 2797 }, false, [2797])).toEqual({
        rule: 'ours',
        full: false,
        refunded: 2797,
      });
      const resent = { ...bare, id: 'ref_1' };
      expect(judge(resent, { refundedAmountMinor: 2000 }, true)).toEqual({
        rule: 'ours',
        full: false,
        refunded: 2000,
      });
    });

    it('adds a resent copy to the other refunds', () => {
      const resent = { id: 'ref_2', refund_amount: 2797, refund_currency: 'USD' };
      expect(judge(resent, { refundedAmountMinor: 2000 }, true, [2000])).toEqual({
        rule: 'ours',
        full: true,
        refunded: 4797,
      });
    });

    it('takes a running total in our currency when the amount paid is missing', () => {
      const verdict = judge(
        {
          id: 'ref_2',
          refund_amount: 797,
          refund_currency: 'USD',
          transaction: { id: 'tran_1', currency: 'USD', refunded_amount: 4797 },
        },
        { refundedAmountMinor: 4000 },
      );
      expect(verdict).toEqual({ rule: 'ours', full: true, refunded: 4797 });
    });

    it('falls back to the ordered price when the charge is unknown', () => {
      const verdict = judge(
        { id: 'ref_1', refund_amount: 3900, refund_currency: 'USD' },
        { paidAmountMinor: null, paidCurrency: null },
      );
      expect(verdict).toEqual({ rule: 'ours', full: true, refunded: 3900 });
    });

    it('caps what is stored at what was paid', () => {
      const verdict = judge({ id: 'ref_1', refund_amount: 9000, refund_currency: 'USD' });
      expect(verdict).toEqual({ rule: 'ours', full: true, refunded: 4797 });
    });
  });

  describe('nothing can be compared', () => {
    it.each([
      ['a bare refund', { refund_amount: 4797 }],
      ['no amount at all', { id: 'ref_1', refund_currency: 'USD' }],
      ['another currency, no transaction', { refund_amount: 4413, refund_currency: 'EUR' }],
      ['a transaction id only', { refund_amount: 4413, transaction: 'tran_1' }],
      ['an empty refund', {}],
    ])('keeps the plan for %s', (_, refund) => {
      const verdict = judge(refund, { refundedAmountMinor: 500 });
      expect(verdict).toEqual({ rule: 'incomparable', full: false, refunded: 500 });
    });
  });

  describe('the transaction status has the last word', () => {
    it('makes refunded full whatever the amounts say, and stores all that was paid', () => {
      const verdict = judge({
        transaction: { ...eur, status: 'refunded', refunded_amount: 1000 },
      });
      expect(verdict).toEqual({ rule: 'total', full: true, refunded: 4797 });
      const refund = judge({
        id: 'ref_1',
        refund_amount: 1000,
        refund_currency: 'EUR',
        transaction: { ...eur, status: 'refunded' },
      });
      expect(refund).toEqual({ rule: 'refund', full: true, refunded: 4797 });
    });

    it('never makes partialRefund full', () => {
      const verdict = judge({
        transaction: { ...eur, status: 'partialRefund', refunded_amount: 4413 },
      });
      expect(verdict).toEqual({ rule: 'total', full: false, refunded: 4797 });
      const ours = judge({
        id: 'ref_1',
        refund_amount: 4797,
        refund_currency: 'USD',
        transaction: { id: 'tran_1', status: 'partialRefund' },
      });
      expect(ours).toEqual({ rule: 'ours', full: false, refunded: 4797 });
    });
  });

  it('never lowers what has gone back', () => {
    const verdict = judge(
      { transaction: { ...eur, refunded_amount: 100 } },
      { refundedAmountMinor: 4000 },
    );
    expect(verdict.refunded).toBe(4000);
  });
});

describe('which charge was taken back', () => {
  type Purchase = Parameters<typeof chargeOf>[0];
  const now = new Date('2026-12-29T12:00:00Z');
  const purchase: Purchase = {
    providerPaymentId: 'ord_1',
    interval: 'month',
    paidAt: now,
    createdAt: now,
  };
  const of = (refund: Record<string, unknown>, payment: Partial<Purchase> = {}) =>
    chargeOf({ ...purchase, ...payment }, reversalObject.parse(refund), now);

  it('goes by the order when both are known', () => {
    expect(of({ order: 'ord_1' })).toBe('purchase');
    expect(of({ transaction: { id: 'tran_1', order: 'ord_1' } })).toBe('purchase');
    expect(of({ order: { id: 'ord_2' } })).toBe('other');
    // A renewal carries the purchase's metadata and checkout, which say nothing.
    expect(
      of({
        transaction: { id: 'tran_2', order: 'ord_2' },
        checkout: { id: 'ch_1', request_id: 'req_1' },
        metadata: { requestId: 'req_1' },
      }),
    ).toBe('other');
    // The refund's own order wins over the one of its transaction.
    expect(of({ order: 'ord_2', transaction: { id: 'tran_1', order: 'ord_1' } })).toBe('other');
  });

  it('takes a one-time product as the purchase', () => {
    expect(of({}, { interval: 'once' })).toBe('purchase');
    expect(of({}, { interval: 'once', providerPaymentId: null })).toBe('purchase');
    expect(of({ order: 'ord_2' }, { interval: 'once' })).toBe('other');
  });

  it('takes a payment not judged yet as the purchase', () => {
    expect(of({ order: 'ord_2' }, { providerPaymentId: null, paidAt: null })).toBe('purchase');
    expect(of({}, { paidAt: null })).toBe('purchase');
    const started = new Date('2025-12-30T12:00:00Z');
    expect(of({}, { interval: 'year', paidAt: null, createdAt: started })).toBe('purchase');
  });

  it('cannot tell a charge of a subscription not judged within one period', () => {
    const unjudged = { providerPaymentId: null, paidAt: null };
    const monthAgo = new Date('2026-11-29T12:00:00Z');
    expect(of({ order: 'ord_2' }, { ...unjudged, createdAt: monthAgo })).toBe('unknown');
    expect(of({}, { ...unjudged, createdAt: monthAgo })).toBe('unknown');
    const yearAgo = new Date('2025-12-29T12:00:00Z');
    expect(of({}, { ...unjudged, interval: 'year', createdAt: yearAgo })).toBe('unknown');
    // A one-time product is still charged once.
    expect(of({}, { ...unjudged, interval: 'once', createdAt: yearAgo })).toBe('purchase');
  });

  it('cannot tell a charge of a judged subscription without both orders', () => {
    expect(of({})).toBe('unknown');
    expect(of({ transaction: 'tran_2' })).toBe('unknown');
    expect(of({ order: 'ord_2' }, { providerPaymentId: null })).toBe('unknown');
  });
});
