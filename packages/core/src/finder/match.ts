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

/*
 * The search is public and names are free text, so the work of one search must not depend on
 * what somebody typed into the guest list.
 */
const MAX_QUERY_WORDS = 4;
/** Per first name and per surname; later words are not searched. */
const MAX_NAME_WORDS = 4;
const MAX_WORD_LETTERS = 24;
/** Cells of edit-distance tables one search may fill: several times what 1500 real guests need. */
export const FUZZY_CELL_BUDGET = 4_000_000;

export interface Meter {
  cells: number;
}

export interface FindOptions {
  limit: number;
  minLength: number;
  /** Whole name words only: no beginnings and no typos, so guessing learns next to nothing. */
  exactOnly?: boolean;
  /** Counts the work done, for tests. */
  meter?: Meter;
}

/**
 * The last row of the Damerau-Levenshtein table (a swap of neighbouring letters counts once):
 * the distance from `a` to every start of `b`. Only cells within `max` of the diagonal are
 * filled; null as soon as no start can be that close.
 */
function lastRow(a: string, b: string, max: number, meter: Meter): number[] | null {
  let previous2: number[] = [];
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  let previousBest = 0;
  for (let i = 1; i <= a.length; i += 1) {
    const row = new Array<number>(b.length + 1).fill(max + 1);
    row[0] = i;
    let rowBest = i;
    const from = Math.max(1, i - max);
    const to = Math.min(b.length, i + max);
    for (let j = from; j <= to; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let best = Math.min(previous[j]! + 1, row[j - 1]! + 1, previous[j - 1]! + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        best = Math.min(best, previous2[j - 2]! + 1);
      }
      row[j] = best;
      rowBest = Math.min(rowBest, best);
    }
    meter.cells += Math.max(0, to - from + 1);
    // A swap reaches two rows back, so two hopeless rows are needed to give up.
    if (rowBest > max && previousBest > max) return null;
    previous2 = previous;
    previous = row;
    previousBest = rowBest;
  }
  return previous;
}

/** Damerau-Levenshtein distance. */
export function distance(a: string, b: string): number {
  return lastRow(a, b, Infinity, { cells: 0 })![b.length]!;
}

const allowedTypos = (length: number): number => (length <= 3 ? 0 : length <= 6 ? 1 : 2);

/** How far a typed key is from the start of a name key; null when they do not resemble. */
function keyScore(typed: string, name: string, exactOnly: boolean, meter: Meter): number | null {
  if (typed === name) return 0;
  if (exactOnly) return null;
  if (name.startsWith(typed)) return 0.5;
  // A single letter only narrows down an initial, it is never fuzzy.
  const budget = allowedTypos(typed.length);
  if (budget === 0) return null;
  // Short words with a wrong first letter are usually another person.
  if (typed.length < 5 && typed[0] !== name[0]) return null;
  if (name.length < typed.length - budget || meter.cells >= FUZZY_CELL_BUDGET) return null;
  const row = lastRow(typed, name.slice(0, typed.length + budget), budget, meter);
  if (!row) return null;
  let best = Infinity;
  for (let length = Math.max(2, typed.length - budget); length < row.length; length += 1) {
    best = Math.min(best, row[length]!);
  }
  return best > budget ? null : 1 + best;
}

function wordScore(
  typed: readonly string[],
  name: readonly string[],
  exactOnly: boolean,
  meter: Meter,
): number | null {
  let best: number | null = null;
  for (const t of typed) {
    for (const n of name) {
      const score = keyScore(t, n, exactOnly, meter);
      if (score !== null && (best === null || score < best)) best = score;
    }
  }
  return best;
}

/**
 * Best assignment of the typed words to distinct words of the name. `words[w][t]` is how far
 * typed word t is from name word w.
 */
function nameScore(typedCount: number, words: readonly (number | null)[][]): number | null {
  // Each typed word needs only its `typedCount` closest name words: the others can take at
  // most all but one of them. This keeps the search small however long the name is.
  const candidates = Array.from({ length: typedCount }, (_, t) =>
    words
      .flatMap((scores, word) => {
        const score = scores[t]!;
        return score === null ? [] : [{ word, score }];
      })
      .sort((a, b) => a.score - b.score)
      .slice(0, typedCount),
  );
  const used = new Set<number>();
  const walk = (at: number): number | null => {
    if (at === typedCount) return 0;
    let best: number | null = null;
    for (const { word, score } of candidates[at]!) {
      if (used.has(word)) continue;
      used.add(word);
      const rest = walk(at + 1);
      used.delete(word);
      if (rest !== null && (best === null || score + rest < best)) best = score + rest;
    }
    return best;
  };
  return walk(0);
}

const cut = (word: string): string => word.slice(0, MAX_WORD_LETTERS);

/**
 * Matches in order of closeness, at most `limit`. A query needs one word of `minLength` letters
 * or more that also keeps two sounds, so "shch" alone does not list everyone with that letter.
 */
export function findPeople<T extends FinderPerson>(
  query: string,
  people: readonly T[],
  { limit, minLength, exactOnly = false, meter = { cells: 0 } }: FindOptions,
): FinderMatch<T>[] {
  const words = nameWords(query).slice(0, MAX_QUERY_WORDS).map(cut);
  const typed = words.map(phoneticKeys);
  const enough = words.some(
    (word, i) => [...word].length >= minLength && typed[i]!.every((key) => key.length >= 2),
  );
  if (!enough) return [];

  // Guests share first names and surnames, so each distinct word is compared once.
  const known = new Map<string, (number | null)[]>();
  const scoresOf = (word: string) => {
    let scores = known.get(word);
    if (!scores) {
      const keys = phoneticKeys(word);
      scores = typed.map((t) => wordScore(t, keys, exactOnly, meter));
      known.set(word, scores);
    }
    return scores;
  };

  const matches: FinderMatch<T>[] = [];
  for (const person of people) {
    const name = [person.firstName, person.lastName].flatMap((part) =>
      nameWords(part).slice(0, MAX_NAME_WORDS).map(cut),
    );
    const score = nameScore(typed.length, name.map(scoresOf));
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
