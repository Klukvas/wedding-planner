/**
 * Edits of the floor plan that this tab has not got to the server yet, kept in the browser so
 * that a closed tab, a crash or an ended session does not lose them. Each tab has its own entry;
 * an entry is taken in by a later page only once the tab that wrote it is gone.
 */
import { elementTypeSchema } from '@wp/core/contracts/floor';
import { seatRefSchema } from '@wp/core/contracts/seating';
import { hallPartsSchema } from '@wp/core/floor';
import { z } from 'zod';
import { PLAIN, type Hall, type HallField, type UnsentAction } from './doc';

const PREFIX = 'wp-floor:';
const VERSION_PREFIX = `${PREFIX}v1:`;
/** Bigger entries are not kept: the browser's quota is shared with everything else. */
export const MAX_ENTRY_BYTES = 256 * 1024;
/** As long as a draft is kept elsewhere in the app. */
export const ENTRY_TTL_MS = 24 * 60 * 60 * 1000;
/** Without Web Locks a tab that has not written for this long is taken for closed. */
export const SILENT_TAB_MS = 60_000;
const HEARTBEAT_MS = 20_000;

export type JournalStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem' | 'key' | 'length'>;

/** The part of the Web Locks API used here; absent in older browsers. */
export interface JournalLocks {
  request(
    name: string,
    options: { ifAvailable?: boolean },
    callback: (lock: unknown) => Promise<unknown>,
  ): Promise<unknown>;
}

const elementSchema = z.object({
  id: z.string(),
  type: elementTypeSchema,
  x: z.number(),
  y: z.number(),
  rotation: z.number(),
  w: z.number(),
  h: z.number(),
  shapeParams: z.record(z.string(), z.union([z.number(), z.boolean()])),
  seatCount: z.number().int(),
  tableLabel: z.string().nullable(),
  text: z.string().nullable(),
  locked: z.boolean(),
  zIndex: z.number().int(),
  revision: z.number().int(),
  deleted: z.boolean(),
});

const propSchema = z.union([
  z.enum([...PLAIN, 'position', 'type']),
  z.templateLiteral(['param:', z.string().regex(/^[A-Za-z]{1,16}$/)]),
]);

const hallChange = <F extends HallField, V extends z.ZodType<Hall[F]>>(id: F, value: V) =>
  z.object({ kind: z.literal('hall'), id: z.literal(id), before: value, after: value });

const changeSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('exists'),
    id: z.string(),
    before: z.boolean(),
    after: z.boolean(),
    element: elementSchema,
  }),
  z.object({
    kind: z.literal('element'),
    id: z.string(),
    prop: propSchema,
    before: z.json(),
    after: z.json(),
  }),
  z.object({
    kind: z.literal('seat'),
    id: z.string(),
    before: seatRefSchema.nullable(),
    after: seatRefSchema.nullable(),
  }),
  z.discriminatedUnion('id', [
    hallChange('widthCm', z.number()),
    hallChange('heightCm', z.number()),
    hallChange('gridCm', z.number()),
    hallChange('parts', hallPartsSchema),
  ]),
]);

const entrySchema = z.object({
  v: z.literal(1),
  at: z.number(),
  planId: z.string(),
  userId: z.string(),
  actions: z.array(
    z.object({
      intent: z.number().int(),
      expectedRevision: z.number().int().optional(),
      writes: z.array(changeSchema).min(1),
    }),
  ),
});

type Entry = z.infer<typeof entrySchema>;

export interface JournalOptions {
  userId: string;
  planId: string;
  storage: JournalStorage;
  locks?: JournalLocks | null;
  now?: () => number;
  tabId?: string;
}

/** Cleared by sign-out: nothing more is written there for whoever uses this browser next. */
const signedOut = new WeakSet<JournalStorage>();

const randomTabId = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('');

const keysOf = (storage: JournalStorage, prefix: string): string[] => {
  const keys: string[] = [];
  for (let i = 0; i < storage.length; i += 1) {
    const key = storage.key(i);
    if (key?.startsWith(prefix)) keys.push(key);
  }
  return keys;
};

/** A failed storage call must never stop the editor; the leave prompt still protects the edits. */
function quietly<T>(what: string, run: () => T): T | undefined {
  try {
    return run();
  } catch (error) {
    console.warn(`floor journal: ${what} failed`, error);
    return undefined;
  }
}

/** The browser's storage, or null where it is blocked (private modes, disabled cookies). */
export function browserStorage(): JournalStorage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

export function browserLocks(): JournalLocks | null {
  if (typeof navigator === 'undefined' || !('locks' in navigator)) return null;
  return navigator.locks as unknown as JournalLocks;
}

/** Removes every kept edit of every user; for sign-out on a shared device. */
export function clearJournals(storage: JournalStorage | null = browserStorage()): void {
  if (!storage) return;
  signedOut.add(storage);
  quietly('clearing', () => {
    for (const key of keysOf(storage, PREFIX)) storage.removeItem(key);
  });
}

export class FloorJournal {
  readonly key: string;
  private readonly prefix: string;
  private readonly storage: JournalStorage;
  private readonly locks: JournalLocks | null;
  private readonly now: () => number;
  /** The actions kept now, as text; null while nothing is kept. */
  private written: string | null = null;
  private releaseLock: (() => void) | null = null;
  private heartbeat: ReturnType<typeof setInterval> | null = null;
  private closed = false;

  constructor(private readonly options: JournalOptions) {
    this.storage = options.storage;
    this.locks = options.locks ?? null;
    this.now = options.now ?? Date.now;
    this.prefix = `${VERSION_PREFIX}${options.userId}:${options.planId}:`;
    this.key = `${this.prefix}${options.tabId ?? randomTabId()}`;
    // Held from the start, so that no other page takes this tab's entry for a closed one.
    this.holdLock();
  }

  /** Nothing of this tab is kept. */
  get empty(): boolean {
    return this.written === null;
  }

  /** Keeps what is unsent now in place of what was kept before; nothing removes the entry. */
  write(actions: readonly UnsentAction[]): void {
    if (signedOut.has(this.storage)) return;
    if (actions.length === 0) {
      this.remove();
      if (this.closed) this.letGo();
      return;
    }
    const text = JSON.stringify(actions);
    if (text === this.written) return;
    if (this.save(text)) {
      this.written = text;
      this.beat();
    } else this.remove();
  }

  /** Whether another tab has left an entry; it may still be open, or the entry of no use. */
  get hasOthers(): boolean {
    const keys = quietly('listing', () => keysOf(this.storage, this.prefix)) ?? [];
    return keys.some((key) => key !== this.key);
  }

  /**
   * Takes the entries of this person's tabs on this plan that are closed, oldest first, and
   * removes them. Broken, foreign or expired entries are removed unread.
   */
  async collect(): Promise<UnsentAction[]> {
    const found: Entry[] = [];
    for (const key of quietly('listing', () => keysOf(this.storage, this.prefix)) ?? []) {
      if (key === this.key) continue;
      const entry = this.locks
        ? ((await this.locks.request(key, { ifAvailable: true }, async (lock) =>
            lock ? this.take(key, false) : null,
          )) as Entry | null)
        : this.take(key, true);
      if (entry) found.push(entry);
    }
    return found.sort((a, b) => a.at - b.at).flatMap((entry) => entry.actions as UnsentAction[]);
  }

  /** The editor has gone; the entry stays until what it holds has been sent. */
  close(): void {
    this.closed = true;
    if (this.written === null) this.letGo();
  }

  private take(key: string, unlocked: boolean): Entry | null {
    const text = quietly('reading', () => this.storage.getItem(key));
    if (text == null) return null;
    const entry = parse(text);
    const valid =
      entry !== null &&
      entry.userId === this.options.userId &&
      entry.planId === this.options.planId &&
      this.now() - entry.at < ENTRY_TTL_MS;
    // Without locks only silence tells that the tab is gone.
    if (valid && unlocked && this.now() - entry.at < SILENT_TAB_MS) return null;
    quietly('removing', () => this.storage.removeItem(key));
    return valid ? entry : null;
  }

  /** False when the entry could not be kept. */
  private save(actions: string): boolean {
    const { planId, userId } = this.options;
    const text = `{"v":1,"at":${this.now()},"planId":${JSON.stringify(planId)},"userId":${JSON.stringify(userId)},"actions":${actions}}`;
    if (new TextEncoder().encode(text).length > MAX_ENTRY_BYTES) {
      console.warn('floor journal: too many unsent edits to keep', { bytes: text.length });
      return false;
    }
    return (
      quietly('saving', () => {
        this.storage.setItem(this.key, text);
        return true;
      }) ?? false
    );
  }

  private remove(): void {
    if (this.written === null) return;
    this.written = null;
    if (this.heartbeat) clearInterval(this.heartbeat);
    this.heartbeat = null;
    quietly('removing', () => this.storage.removeItem(this.key));
  }

  /** Without Web Locks the entry is rewritten now and then, to say that this tab is alive. */
  private beat(): void {
    if (this.locks || this.heartbeat) return;
    this.heartbeat = setInterval(() => {
      if (this.written !== null && !signedOut.has(this.storage)) this.save(this.written);
    }, HEARTBEAT_MS);
  }

  private holdLock(): void {
    if (!this.locks) return;
    const held = new Promise<void>((resolve) => {
      this.releaseLock = resolve;
    });
    this.locks
      .request(this.key, {}, () => held)
      .catch((error: unknown) => {
        console.warn('floor journal: lock failed', error);
      });
  }

  private letGo(): void {
    this.releaseLock?.();
    this.releaseLock = null;
  }
}

function parse(text: string): Entry | null {
  try {
    const result = entrySchema.safeParse(JSON.parse(text));
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}
