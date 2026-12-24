/** Sums of the budget, in minor units of the wedding currency. */
import { sumMinor } from '../money.js';

export interface BudgetLine {
  plannedMinor: number;
  actualMinor: number | null;
}

export interface PaymentLine {
  amountMinor: number;
  status: 'planned' | 'paid' | 'cancelled';
}

export interface BudgetTotals {
  plannedMinor: number;
  actualMinor: number;
  /** Money that has left, and money promised but not yet paid. */
  paidMinor: number;
  scheduledMinor: number;
  /** Plan minus actual; negative when the budget is exceeded. */
  remainingMinor: number;
}

export function itemTotals(items: readonly BudgetLine[]) {
  return {
    plannedMinor: sumMinor(items.map((i) => i.plannedMinor)),
    actualMinor: sumMinor(items.map((i) => i.actualMinor ?? 0)),
  };
}

export function paymentTotals(payments: readonly PaymentLine[]) {
  const of = (status: PaymentLine['status']) =>
    sumMinor(payments.filter((p) => p.status === status).map((p) => p.amountMinor));
  return { paidMinor: of('paid'), scheduledMinor: of('planned') };
}

export function budgetTotals(
  items: readonly BudgetLine[],
  payments: readonly PaymentLine[],
): BudgetTotals {
  const planned = itemTotals(items);
  return {
    ...planned,
    ...paymentTotals(payments),
    remainingMinor: planned.plannedMinor - planned.actualMinor,
  };
}

/** What is still owed to a vendor with an agreed total; never below zero. */
export function vendorOutstanding(
  totalMinor: number | null,
  payments: readonly PaymentLine[],
): number | null {
  if (totalMinor === null) return null;
  return Math.max(0, totalMinor - paymentTotals(payments).paidMinor);
}
