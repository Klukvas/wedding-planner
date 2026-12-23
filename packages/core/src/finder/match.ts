/**
 * Typo-tolerant lookup of a guest by name. Deliberately narrow: the finder is public, so a
 * query must resemble the start of a name, and only the best few matches leave this module.
 */
import { nameWords, phoneticKeys } from './phonetic.js';

export interface FinderPerson {
  id: string;
  firstName: string;
  lastName: string;
}

export interface FinderMatch<T> {
  person: T;
  /** 0 is an exact name; higher is further from what was typed. */
  score: number;
}

/** Damerau-Levenshtein distance: a swap of neighbouring letters counts once. */
export function distance(a: string, b: string): number {
  let previous2: number[] = [];
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    const row = [i];
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let best = Math.min(previous[j]! + 1, row[j - 1]! + 1, previous[j - 1]! + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        best = Math.min(best, previous2[j - 2]! + 1);
      }
      row.push(best);
    }
    previous2 = previous;
    previous = row;
  }
  return previous[b.length]!;
}

const allowedTypos = (length: number): number => (length <= 3 ? 0 : length <= 6 ? 1 : 2);

/** How far a typed key is from the start of a name key; null when they do not resemble. */
function keyScore(typed: string, name: string): number | null {
  if (typed === name) return 0;
  if (name.startsWith(typed)) return 0.5;
  // A single letter only narrows down an initial, it is never fuzzy.
  const budget = allowedTypos(typed.length);
  if (budget === 0) return null;
  let best: number | null = null;
  for (let length = typed.length - budget; length <= typed.length + budget; length += 1) {
    if (length < 2 || length > name.length) continue;
    const d = distance(typed, name.slice(0, length));
    if (d > budget || (best !== null && d >= best)) continue;
    // Short words with a wrong first letter are usually another person.
    if (d > 0 && typed.length < 5 && typed[0] !== name[0]) continue;
    best = d;
  }
  return best === null ? null : 1 + best;
}

function wordScore(typed: readonly string[], name: readonly string[]): number | null {
  let best: number | null = null;
  for (const t of typed) {
    for (const n of name) {
      const score = keyScore(t, n);
      if (score !== null && (best === null || score < best)) best = score;
    }
  }
  return best;
}

/** Best assignment of the typed words to distinct words of the name. */
function nameScore(typed: string[][], name: string[][]): number | null {
  const used = new Set<number>();
  const walk = (at: number): number | null => {
    if (at === typed.length) return 0;
    let best: number | null = null;
    name.forEach((word, i) => {
      if (used.has(i)) return;
      const score = wordScore(typed[at]!, word);
      if (score === null) return;
      used.add(i);
      const rest = walk(at + 1);
      used.delete(i);
      if (rest !== null && (best === null || score + rest < best)) best = score + rest;
    });
    return best;
  };
  return walk(0);
}

const MAX_QUERY_WORDS = 4;

/**
 * Matches in order of closeness, at most `limit`. A query needs one word of `minLength` letters
 * or more that also keeps two sounds, so "shch" alone does not list everyone with that letter.
 */
export function findPeople<T extends FinderPerson>(
  query: string,
  people: readonly T[],
  { limit, minLength }: { limit: number; minLength: number },
): FinderMatch<T>[] {
  const words = nameWords(query).slice(0, MAX_QUERY_WORDS);
  const typed = words.map(phoneticKeys);
  const enough = words.some(
    (word, i) => [...word].length >= minLength && typed[i]!.every((key) => key.length >= 2),
  );
  if (!enough) return [];

  const matches: FinderMatch<T>[] = [];
  for (const person of people) {
    const name = nameWords(`${person.firstName} ${person.lastName}`).map(phoneticKeys);
    const score = nameScore(typed, name);
    if (score !== null) matches.push({ person, score });
  }
  const collator = new Intl.Collator('uk');
  return matches
    .sort(
      (a, b) =>
        a.score - b.score ||
        collator.compare(a.person.lastName, b.person.lastName) ||
        collator.compare(a.person.firstName, b.person.firstName) ||
        (a.person.id < b.person.id ? -1 : 1),
    )
    .slice(0, limit);
}
