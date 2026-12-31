import { readDraft, removeDraft } from './query/draft';

/**
 * What a visitor typed on the "create your own" card of the home page, kept for this tab until
 * the new wedding opens. It never leaves the browser: no address, log or server sees it before
 * the wedding is created.
 */
export interface StartWedding {
  partner1: string;
  partner2: string;
  date: string;
}

const KEY = 'start-wedding';
/** The same envelope as `lib/query/draft.ts`, so its reader and its day limit apply. */
const STORED = `wp-draft:${KEY}`;
/** The limit of a partner name in the wedding contract. */
export const NAME_MAX = 80;

const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '');

/** A real calendar day as `YYYY-MM-DD`, or nothing. */
function day(value: unknown): string {
  const date = text(value);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return '';
  const parsed = new Date(`${date}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(date) ? date : '';
}

/** Anything stored by hand or by an older build is checked; a bad field is simply empty. */
export function checkStart(raw: unknown): StartWedding | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Record<string, unknown>;
  const name = (v: unknown) => text(v).slice(0, NAME_MAX);
  const start = {
    partner1: name(value.partner1),
    partner2: name(value.partner2),
    date: day(value.date),
  };
  return start.partner1 || start.partner2 || start.date ? start : null;
}

/** Written only when something is filled; an empty card forgets an older entry instead. */
export function writeStart(values: StartWedding): void {
  const start = checkStart(values);
  if (!start) return forgetStart();
  try {
    window.sessionStorage.setItem(STORED, JSON.stringify({ at: Date.now(), value: start }));
  } catch {
    // Private mode without storage: the wizard simply starts empty.
  }
}

/** Reads without removing, so a render that runs twice gets the same values. */
export const readStart = (): StartWedding | null => checkStart(readDraft(KEY, 'tab'));

export const forgetStart = (): void => removeDraft(KEY, 'tab');

/** Where a couple goes after sign-up from the card. A constant, never taken from the address. */
export const START_PATH = '/app/new';
