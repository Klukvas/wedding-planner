/** Table numbers are typed by hand and survive copying a plan, so they may repeat or be missing. */
import { isTableType, type ElementType } from '../floor/index.js';
import { compareTables } from '../print/index.js';

export interface TableLabelProblems {
  /** Numbers that more than one table carries. */
  duplicates: string[];
  /** Tables without a number. */
  unlabelled: number;
}

export function tableLabelProblems(
  elements: readonly { type: ElementType; tableLabel: string | null }[],
): TableLabelProblems {
  const seen = new Map<string, number>();
  let unlabelled = 0;
  for (const element of elements) {
    if (!isTableType(element.type)) continue;
    const label = element.tableLabel?.trim();
    if (label) seen.set(label, (seen.get(label) ?? 0) + 1);
    else unlabelled += 1;
  }
  const duplicates = [...seen].filter(([, count]) => count > 1).map(([label]) => label);
  return { duplicates: duplicates.sort(compareTables), unlabelled };
}
