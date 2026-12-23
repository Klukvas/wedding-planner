/**
 * Table numbers are typed by hand and survive copying a plan, so they may repeat or be missing.
 * Documents keep such tables apart; this tells the couple before they print.
 */
import { isTableType, type ElementType } from '../floor/index.js';
import { compareTables } from './lists.js';

export interface TableLabelProblems {
  /** Numbers that more than one table carries. */
  duplicates: string[];
  /** Tables without a number. */
  unlabelled: number;
}

export function tableLabelProblems(
  elements: readonly { type: ElementType; tableLabel?: string | null; deleted?: boolean }[],
): TableLabelProblems {
  const seen = new Map<string, number>();
  let unlabelled = 0;
  for (const element of elements) {
    if (element.deleted || !isTableType(element.type)) continue;
    const label = element.tableLabel?.trim();
    if (label) seen.set(label, (seen.get(label) ?? 0) + 1);
    else unlabelled += 1;
  }
  return {
    duplicates: [...seen]
      .filter(([, count]) => count > 1)
      .map(([label]) => label)
      .sort(compareTables),
    unlabelled,
  };
}
