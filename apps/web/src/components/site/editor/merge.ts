/**
 * How unsaved edits are laid over what the server holds, and over what a partner saved meanwhile.
 *
 * The rule everywhere: a value only one side changed is taken from that side; a value both changed
 * differently keeps the editor's own and is reported, so nothing disappears without a word.
 * Lists are merged by what identifies their items, never replaced as a whole.
 */
import { LOCALES } from '@wp/config/locales';
import {
  DRESS_COLOR_LIMIT,
  FAQ_LIMIT,
  type FaqItem,
  type SectionSetting,
  type SiteContent,
  type SiteEditorDto,
  type SiteUpdateInput,
} from '@wp/core/contracts/site';

export type Patch = Omit<SiteUpdateInput, 'version'>;

/** Where in the editor something was changed by both; the names of its tabs. */
export type Area = 'template' | 'style' | 'texts' | 'photos' | 'sections' | 'gift';

/** Everything a patch can change, with pictures reduced to their ids. */
export interface DraftState {
  templateKey: SiteEditorDto['templateKey'];
  tokens: SiteEditorDto['tokens'];
  content: SiteContent;
  sections: SectionSetting[];
  dressColors: string[];
  gift: SiteEditorDto['gift'];
  photoAlbumUrl: string | null;
  envelopeEnabled: boolean;
  slots: Record<string, string>;
  gallery: { id: string; alt: string }[];
}

export function stateOf(dto: SiteEditorDto): DraftState {
  return {
    templateKey: dto.templateKey,
    tokens: dto.tokens,
    content: dto.content,
    sections: dto.sections,
    dressColors: dto.dressColors,
    gift: dto.gift,
    photoAlbumUrl: dto.photoAlbumUrl,
    envelopeEnabled: dto.envelopeEnabled,
    slots: Object.fromEntries(
      Object.entries(dto.media.slots ?? {}).map(([slot, image]) => [slot, image.id]),
    ),
    gallery: (dto.media.gallery ?? []).map(({ id, alt }) => ({ id, alt })),
  };
}

export function applyToState(state: DraftState, patch: Patch): DraftState {
  const slots = { ...state.slots };
  for (const [slot, id] of Object.entries(patch.slots ?? {})) {
    if (id) slots[slot] = id;
    else delete slots[slot];
  }
  return {
    templateKey: patch.templateKey ?? state.templateKey,
    tokens: patch.tokens ?? state.tokens,
    content: (patch.content as SiteContent | undefined) ?? state.content,
    sections: patch.sections ?? state.sections,
    dressColors: patch.dressColors ?? state.dressColors,
    gift: patch.gift === undefined ? state.gift : (patch.gift as DraftState['gift']),
    photoAlbumUrl: patch.photoAlbumUrl === undefined ? state.photoAlbumUrl : patch.photoAlbumUrl,
    envelopeEnabled: patch.envelopeEnabled ?? state.envelopeEnabled,
    slots,
    gallery: patch.gallery ?? state.gallery,
  };
}

/** The editor's picture of the invitation while changes are still on their way. */
export function applyPatch(server: SiteEditorDto, patch: Patch): SiteEditorDto {
  const next = applyToState(stateOf(server), patch);
  const slots = { ...server.media.slots };
  for (const [slot, id] of Object.entries(patch.slots ?? {})) {
    if (id === null) delete slots[slot as keyof typeof slots];
  }
  const byId = new Map(server.media.gallery.map((image) => [image.id, image]));
  const gallery = patch.gallery
    ? patch.gallery.flatMap(({ id, alt }) => {
        const image = byId.get(id);
        return image ? [{ ...image, alt }] : [];
      })
    : server.media.gallery;
  const { slots: _slots, gallery: _gallery, ...fields } = next;
  return { ...server, ...fields, media: { slots, gallery } };
}

/** Patches of the same draft, the later one winning. */
export function combine(earlier: Patch, later: Patch): Patch {
  const slots = earlier.slots || later.slots ? { ...earlier.slots, ...later.slots } : null;
  return { ...earlier, ...later, ...(slots ? { slots } : null) };
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** The server trims texts and drops empty ones, which is not somebody else's edit. */
function normal(value: unknown): unknown {
  if (typeof value === 'string') return value.trim() || undefined;
  if (Array.isArray(value)) return value.length ? value.map(normal) : undefined;
  if (!isObject(value)) return value ?? undefined;
  const entries = Object.keys(value)
    .sort()
    .map((key) => [key, normal(value[key])] as const)
    .filter(([, v]) => v !== undefined);
  return entries.length ? Object.fromEntries(entries) : undefined;
}

export const same = (a: unknown, b: unknown) =>
  JSON.stringify(normal(a)) === JSON.stringify(normal(b));

function merge<T>(base: T, theirs: T, mine: T, clash: () => void): T {
  if (same(mine, base)) return theirs;
  if (same(theirs, base) || same(theirs, mine)) return mine;
  if (isObject(theirs) && isObject(mine)) {
    const before: Record<string, unknown> = isObject(base) ? base : {};
    const out: Record<string, unknown> = {};
    for (const key of new Set([...Object.keys(theirs), ...Object.keys(mine)])) {
      const value = merge(before[key], theirs[key], mine[key], clash);
      if (value !== undefined) out[key] = value;
    }
    return out as T;
  }
  clash();
  return mine;
}

interface ListRules<T> {
  id: (item: T) => string;
  /** Recognises an item that was edited, for lists whose items have no id of their own. */
  similar?: (before: T, after: T) => boolean;
  /** Whether an edit keeps an item the other side removed. */
  keepEdited?: boolean;
}

/** Which item of `side` each item of `base` became, and what is new in `side`. */
function match<T>(base: readonly T[], side: readonly T[], rules: ListRules<T>) {
  const taken = new Set<number>();
  const found: (number | undefined)[] = base.map(() => undefined);
  const pair = (fits: (before: T, after: T) => boolean) =>
    base.forEach((before, i) => {
      if (found[i] !== undefined) return;
      const j = side.findIndex((after, k) => !taken.has(k) && fits(before, after));
      if (j < 0) return;
      found[i] = j;
      taken.add(j);
    });
  pair((a, b) => rules.id(a) === rules.id(b));
  if (rules.similar) pair(rules.similar);
  /** Keys in the order of this side. */
  const keys = side.map((_, j) => {
    const i = found.indexOf(j);
    return i >= 0 ? `base${i}` : null;
  });
  return { found, keys, added: side.filter((_, j) => !taken.has(j)) };
}

function mergeList<T>(
  base: readonly T[],
  theirs: readonly T[],
  mine: readonly T[],
  rules: ListRules<T>,
  clash: () => void,
): T[] {
  if (same(mine, base)) return [...theirs];
  if (same(theirs, base)) return [...mine];
  const a = match(base, theirs, rules);
  const b = match(base, mine, rules);
  const result = new Map<string, T>();
  base.forEach((before, i) => {
    const t = a.found[i] === undefined ? undefined : theirs[a.found[i]!];
    const m = b.found[i] === undefined ? undefined : mine[b.found[i]!];
    if (t !== undefined && m !== undefined) {
      result.set(`base${i}`, merge(before, t, m, clash));
      return;
    }
    const left = t ?? m;
    if (left !== undefined && rules.keepEdited && !same(left, before)) {
      clash();
      result.set(`base${i}`, left);
    }
  });
  const known = new Set([...result.values()].map(rules.id));
  const extra: [string, T][] = [];
  for (const [side, items] of [
    ['theirs', a.added],
    ['mine', b.added],
  ] as const) {
    items.forEach((item, i) => {
      if (known.has(rules.id(item))) return;
      known.add(rules.id(item));
      extra.push([`${side}${i}`, item]);
    });
  }
  const moved = (keys: (string | null)[]) => {
    const order = keys.flatMap((key) => (key && result.has(key) ? [Number(key.slice(4))] : []));
    return order.some((index, i) => i > 0 && index < order[i - 1]!) ? order.join() : null;
  };
  const movedHere = moved(b.keys);
  const movedThere = moved(a.keys);
  if (movedHere && movedThere && movedHere !== movedThere) clash();
  const leading = movedHere ? b.keys : a.keys;
  const ordered = leading.flatMap((key) => (key && result.has(key) ? [result.get(key) as T] : []));
  const placed = new Set(leading);
  for (const [key, value] of result) if (!placed.has(key)) ordered.push(value);
  return [...ordered, ...extra.map(([, value]) => value)];
}

const question = (item: FaqItem) => item.question.trim();
const answer = (item: FaqItem) => item.answer.trim();

function mergeContent(
  base: SiteContent,
  theirs: SiteContent,
  mine: SiteContent,
  clash: () => void,
): SiteContent {
  const out: Record<string, unknown> = {};
  for (const locale of LOCALES) {
    const { faq: before = [], ...was } = base[locale] ?? {};
    const { faq: there = [], ...now } = theirs[locale] ?? {};
    const { faq: here = [], ...own } = mine[locale] ?? {};
    const texts: Record<string, unknown> = merge(was, now, own, clash) ?? {};
    const questions = mergeList<FaqItem>(
      before,
      there,
      here,
      {
        id: (item) => JSON.stringify([question(item), answer(item)]),
        similar: (a, b) => question(a) === question(b) || answer(a) === answer(b),
        keepEdited: true,
      },
      clash,
    );
    if (questions.length > FAQ_LIMIT) clash();
    const merged = questions.length ? { ...texts, faq: questions.slice(0, FAQ_LIMIT) } : texts;
    if (Object.keys(merged).length) out[locale] = merged;
  }
  return out as SiteContent;
}

export interface Rebased {
  /** What is still to be saved on top of `theirs`. */
  patch: Patch;
  conflicts: Area[];
}

/** Carries the edits of `patch`, made on `base`, over to `theirs`. */
export function rebaseState(base: DraftState, theirs: DraftState, patch: Patch): Rebased {
  const mine = applyToState(base, patch);
  const conflicts = new Set<Area>();
  const clash = (area: Area) => () => void conflicts.add(area);
  const field = <K extends keyof DraftState>(key: K, area: Area) =>
    merge<DraftState[K]>(base[key], theirs[key], mine[key], clash(area));

  const colors = mergeList(
    base.dressColors,
    theirs.dressColors,
    mine.dressColors,
    { id: (color) => color.toLowerCase() },
    clash('sections'),
  );
  if (colors.length > DRESS_COLOR_LIMIT) conflicts.add('sections');

  const merged: DraftState = {
    templateKey: field('templateKey', 'template'),
    tokens: field('tokens', 'style') ?? {},
    content: mergeContent(base.content, theirs.content, mine.content, clash('texts')),
    sections: mergeList(
      base.sections,
      theirs.sections,
      mine.sections,
      { id: (section) => section.key },
      clash('sections'),
    ),
    dressColors: colors.slice(0, DRESS_COLOR_LIMIT),
    gift: field('gift', 'gift') ?? null,
    photoAlbumUrl: field('photoAlbumUrl', 'sections') ?? null,
    envelopeEnabled: field('envelopeEnabled', 'sections'),
    slots: field('slots', 'photos') ?? {},
    // A photo removed on either side stays removed: only ids the server still has are sent.
    gallery: mergeList(
      base.gallery,
      theirs.gallery,
      mine.gallery,
      { id: (picture) => picture.id },
      clash('photos'),
    ),
  };

  const out: Record<string, unknown> = {};
  for (const key of Object.keys(patch) as (keyof Patch)[]) {
    if (key === 'slots') continue;
    if (!same(merged[key], theirs[key])) out[key] = merged[key];
  }
  if (patch.slots) {
    const slots: Record<string, string | null> = {};
    for (const slot of new Set([...Object.keys(theirs.slots), ...Object.keys(merged.slots)])) {
      if (theirs.slots[slot] !== merged.slots[slot]) slots[slot] = merged.slots[slot] ?? null;
    }
    if (Object.keys(slots).length) out.slots = slots;
  }
  return { patch: out as Patch, conflicts: [...conflicts] };
}

export const rebase = (base: SiteEditorDto, theirs: SiteEditorDto, mine: Patch): Rebased =>
  rebaseState(stateOf(base), stateOf(theirs), mine);

/**
 * The patch that takes an applied proposal back. Whatever was changed again since then stays:
 * only what still holds the applied value returns to what it was.
 */
export function undoPatch(now: DraftState, before: DraftState, applied: Patch): Patch {
  const after = applyToState(before, applied);
  const full: Patch = {};
  for (const key of Object.keys(applied) as (keyof Patch)[]) {
    if (key !== 'slots') (full as Record<string, unknown>)[key] = before[key];
  }
  if (applied.slots) {
    full.slots = Object.fromEntries(
      Object.keys(applied.slots).map((slot) => [slot, before.slots[slot] ?? null]),
    ) as Patch['slots'];
  }
  // "Theirs" is the way back and "mine" is today's state, so a later edit wins over the undo.
  const target = applyToState(after, full);
  const merged = rebaseState(after, target, diff(after, now)).patch;
  return diff(now, applyToState(target, merged));
}

/** The patch that turns one state into another. */
export function diff(from: DraftState, to: DraftState): Patch {
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(to) as (keyof DraftState)[]) {
    if (key === 'slots' || same(from[key], to[key])) continue;
    out[key] = to[key];
  }
  const slots: Record<string, string | null> = {};
  for (const slot of new Set([...Object.keys(from.slots), ...Object.keys(to.slots)])) {
    if (from.slots[slot] !== to.slots[slot]) slots[slot] = to.slots[slot] ?? null;
  }
  if (Object.keys(slots).length) out.slots = slots;
  return out as Patch;
}
