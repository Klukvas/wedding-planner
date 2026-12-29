import { SetMetadata, type ExecutionContext } from '@nestjs/common';
import type { Reflector } from '@nestjs/core';
import { LIMITS } from '@wp/config/limits';
import { MAX_SEATS_PER_ELEMENT } from '@wp/core/floor';

export const BULK_WRITE_KEY = 'wp:bulk-write';

/** A route whose body lists what it changes: only a long list makes it a bulk write. */
export interface BulkRule {
  /** Body fields holding the items; their lengths are added up. */
  list: string | readonly string[];
  /** More items than this is a bulk write; this many or fewer is an ordinary save. */
  over: number;
}

/**
 * The largest ordinary action on each kind of list. The hall plan sends every seat change and
 * every move of two or more elements through the list routes, so these must stay above anything
 * a person does by hand, and below a whole guest list or hall plan.
 */
export const ORDINARY = {
  /** Every seat of the largest table: seating, clearing or removing one table, or a household. */
  seats: MAX_SEATS_PER_ELEMENT,
  /**
   * A group of tables dragged together, with their captions: a 300-guest hall has about 30
   * tables, and a plan holds up to 500 elements.
   */
  moves: 50,
  /** Rows picked by hand: the people of one household, or a few households. */
  rows: LIMITS.maxHouseholdSize,
} as const;

/**
 * A write over a whole guest list, hall plan or wedding. These share a few places across all
 * accounts (common/write-admission.ts), so the rest of the connections stay free for reads,
 * sign-in, guests' answers and ordinary saves. A save of one thing never carries it; a route
 * that takes a list of any length carries a rule, so a short list stays an ordinary save.
 */
export const BulkWrite = (rule?: BulkRule) => SetMetadata(BULK_WRITE_KEY, rule ?? true);

export function isBulkWrite(
  reflector: Reflector,
  context: ExecutionContext,
  body?: unknown,
): boolean {
  const rule = reflector.getAllAndOverride<BulkRule | boolean | undefined>(BULK_WRITE_KEY, [
    context.getHandler(),
    context.getClass(),
  ]);
  if (typeof rule !== 'object') return Boolean(rule);
  return itemsIn(body, rule.list) > rule.over;
}

/**
 * The body is not validated yet. Anything of another shape counts as no items: validation then
 * refuses it before any database work, as it would without this count.
 */
function itemsIn(body: unknown, list: BulkRule['list']): number {
  if (typeof body !== 'object' || body === null) return 0;
  let count = 0;
  for (const field of [list].flat()) {
    const items = (body as Record<string, unknown>)[field];
    if (Array.isArray(items)) count += items.length;
  }
  return count;
}
