/**
 * How unsaved edits are laid over what the server holds, and over what a partner saved meanwhile.
 *
 * The rule everywhere: a value only one side changed is taken from that side; a value both changed
 * differently keeps the editor's own and is reported. An own change that cannot be kept at all is
 * reported as dropped, so nothing disappears without a word.
 * Lists are merged by what identifies their items, never replaced as a whole.
 */
import { LOCALES } from '@wp/config/locales';
import {
  DRESS_COLOR_LIMIT,
  FAQ_LIMIT,
  type FaqItem,
  type Focus,
  type SectionSetting,
  type SiteContent,
  type SiteEditorDto,
  type SiteUpdateInput,
} from '@wp/core/contracts/site';

export type Patch = Omit<SiteUpdateInput, 'version'>;

/** Where in the editor something was changed by both; the names of its tabs. */
export type Area = 'template' | 'style' | 'texts' | 'photos' | 'sections' | 'gift';

/** The chosen point of each photograph, by id. */
type Points = Record<string, Focus>;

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
  gallery: Picture[];
  focus: Points;
}

/** A gallery entry. It may hold more about a photo than this editor knows of; that travels along. */
export type Picture = { id: string; alt: string };

const shownIds = (state: DraftState) =>
  new Set([...Object.values(state.slots), ...state.gallery.map((picture) => picture.id)]);

export function stateOf(dto: SiteEditorDto): DraftState {
  const images = [...Object.values(dto.media.slots ?? {}), ...(dto.media.gallery ?? [])];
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
    // Size and addresses describe the file and are never sent back.
    gallery: (dto.media.gallery ?? []).map(
      ({ src: _src, width: _width, height: _height, widths: _widths, focus: _focus, ...own }) =>
        own,
    ),
    focus: Object.fromEntries(
      images.flatMap((image) => (image.focus ? [[image.id, image.focus]] : [])),
    ),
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
    // An entry that names a photo without saying everything about it leaves the rest as it was.
    gallery: patch.gallery
      ? patch.gallery.map((entry) => ({
          ...state.gallery.find((picture) => picture.id === entry.id),
          ...entry,
        }))
      : state.gallery,
    focus: patch.focus ? { ...state.focus, ...patch.focus } : state.focus,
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
    ? patch.gallery.flatMap((entry) => {
        const image = byId.get(entry.id);
        return image ? [{ ...image, ...entry }] : [];
      })
    : server.media.gallery;
  const { slots: _slots, gallery: _gallery, focus, ...fields } = next;
  const aimed = <T extends { id: string }>(image: T): T =>
    focus[image.id] ? { ...image, focus: focus[image.id] } : image;
  for (const slot of Object.keys(slots) as (keyof typeof slots)[])
    slots[slot] = aimed(slots[slot]!);
  return { ...server, ...fields, media: { slots, gallery: gallery.map(aimed) } };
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
  /** "Theirs" is only the editor's own earlier typing, so a removal made now stands. */
  own?: boolean;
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

interface Report {
  /** Both changed it; the editor's own is what stays. */
  clash: () => void;
  /** The editor's own change could not be kept. */
  drop: () => void;
}

function mergeList<T>(
  base: readonly T[],
  theirs: readonly T[],
  mine: readonly T[],
  rules: ListRules<T>,
  { clash, drop }: Report,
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
    if (left === undefined || same(left, before)) return;
    if (rules.keepEdited && !(rules.own && m === undefined)) {
      result.set(`base${i}`, left);
      // Kept against a removal of theirs, it is the own edit; against an own removal it is not.
      if (m === undefined) drop();
      else clash();
    } else if (m !== undefined) drop();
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
  report: Report,
  own: boolean,
): SiteContent {
  const out: Record<string, unknown> = {};
  for (const locale of LOCALES) {
    const { faq: before = [], ...was } = base[locale] ?? {};
    const { faq: there = [], ...now } = theirs[locale] ?? {};
    const { faq: here = [], ...ours } = mine[locale] ?? {};
    const texts: Record<string, unknown> = merge(was, now, ours, report.clash) ?? {};
    const questions = mergeList<FaqItem>(
      before,
      there,
      here,
      {
        id: (item) => JSON.stringify([question(item), answer(item)]),
        similar: (a, b) => question(a) === question(b) || answer(a) === answer(b),
        keepEdited: true,
        own,
      },
      report,
    );
    if (questions.length > FAQ_LIMIT) report.drop();
    const merged = questions.length ? { ...texts, faq: questions.slice(0, FAQ_LIMIT) } : texts;
    if (Object.keys(merged).length) out[locale] = merged;
  }
  return out as SiteContent;
}

/**
 * A point is taken whole from one side: across from one and down from the other is a point nobody
 * chose. It goes with its photograph.
 */
function mergeFocus(base: Points, theirs: Points, mine: Points, report: Report): Points {
  const out: Points = {};
  for (const id of new Set([...Object.keys(theirs), ...Object.keys(mine)])) {
    const [before, there, here] = [base[id], theirs[id], mine[id]];
    if (here === undefined || same(here, before)) {
      if (there) out[id] = there;
    } else if (there === undefined && before !== undefined) report.drop();
    else {
      if (there && !same(there, before) && !same(there, here)) report.clash();
      out[id] = here;
    }
  }
  return out;
}

/** The points to send: those that differ, of photographs that are still shown. */
function newPoints(from: DraftState, to: DraftState): Points | null {
  const shown = shownIds(to);
  const changed = Object.entries(to.focus).filter(
    ([id, focus]) => shown.has(id) && !same(from.focus[id], focus),
  );
  return changed.length ? Object.fromEntries(changed) : null;
}

export interface Rebased {
  /** What is still to be saved on top of `theirs`. */
  patch: Patch;
  /** Where both changed the same thing and the editor's own stays. */
  conflicts: Area[];
  /** Where a change of the editor's own could not be kept. */
  dropped: Area[];
}

/**
 * Carries the edits of `patch`, made on `base`, over to `theirs`. `own` says that nobody else
 * has written between the two: the difference is the editor's own.
 */
export function rebaseState(
  base: DraftState,
  theirs: DraftState,
  patch: Patch,
  own = false,
): Rebased {
  const mine = applyToState(base, patch);
  const conflicts = new Set<Area>();
  const dropped = new Set<Area>();
  const clash = (area: Area) => () => void conflicts.add(area);
  const report = (area: Area): Report => ({
    clash: clash(area),
    drop: () => void dropped.add(area),
  });
  const field = <K extends keyof DraftState>(key: K, area: Area) =>
    merge<DraftState[K]>(base[key], theirs[key], mine[key], clash(area));

  const colors = mergeList(
    base.dressColors,
    theirs.dressColors,
    mine.dressColors,
    { id: (color) => color.toLowerCase() },
    report('sections'),
  );
  if (colors.length > DRESS_COLOR_LIMIT) dropped.add('sections');

  const merged: DraftState = {
    templateKey: field('templateKey', 'template'),
    tokens: field('tokens', 'style') ?? {},
    content: mergeContent(base.content, theirs.content, mine.content, report('texts'), own),
    sections: mergeList(
      base.sections,
      theirs.sections,
      mine.sections,
      { id: (section) => section.key },
      report('sections'),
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
      report('photos'),
    ),
    focus: mergeFocus(base.focus, theirs.focus, mine.focus, report('photos')),
  };

  const out: Record<string, unknown> = {};
  for (const key of Object.keys(patch) as (keyof Patch)[]) {
    if (key === 'slots' || key === 'focus') continue;
    if (!same(merged[key], theirs[key])) out[key] = merged[key];
  }
  const points = patch.focus && newPoints(theirs, merged);
  if (points) out.focus = points;
  if (patch.slots) {
    const slots: Record<string, string | null> = {};
    for (const slot of new Set([...Object.keys(theirs.slots), ...Object.keys(merged.slots)])) {
      if (theirs.slots[slot] !== merged.slots[slot]) slots[slot] = merged.slots[slot] ?? null;
    }
    if (Object.keys(slots).length) out.slots = slots;
  }
  return { patch: out as Patch, conflicts: [...conflicts], dropped: [...dropped] };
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
    if (key === 'slots' || key === 'focus' || same(from[key], to[key])) continue;
    out[key] = to[key];
  }
  const points = newPoints(from, to);
  if (points) out.focus = points;
  const slots: Record<string, string | null> = {};
  for (const slot of new Set([...Object.keys(from.slots), ...Object.keys(to.slots)])) {
    if (from.slots[slot] !== to.slots[slot]) slots[slot] = to.slots[slot] ?? null;
  }
  if (Object.keys(slots).length) out.slots = slots;
  return out as Patch;
}

/** A question as the editor shows it: possibly half written, with a key that keeps its field. */
export type ShownQuestion = FaqItem & { key: number };

/** Both halves are there, so the pair can be saved. */
export const written = (item: FaqItem) => Boolean(item.question.trim() && item.answer.trim());

/**
 * The questions on screen after the saved list changed under them. Half-written ones are only
 * here, so they stay; the rest is what is saved, each keeping its field where it can be told.
 */
export function followFaq(
  shown: readonly ShownQuestion[],
  saved: readonly FaqItem[],
): readonly ShownQuestion[] {
  const complete = shown.filter(written);
  const content = ({ question, answer }: FaqItem) => ({ question, answer });
  if (same(complete.map(content), saved.filter(written).map(content))) return shown;
  let next = Math.max(-1, ...shown.map((item) => item.key)) + 1;
  const free = new Set(complete);
  const take = (fits: (item: ShownQuestion) => boolean) => {
    const found = [...free].find(fits);
    if (found) free.delete(found);
    return found?.key;
  };
  const followed = saved.map((item) => ({
    ...item,
    key:
      take((it) => same(it.question, item.question) && same(it.answer, item.answer)) ??
      take((it) => same(it.question, item.question) || same(it.answer, item.answer)) ??
      next++,
  }));
  return [...followed, ...shown.filter((item) => !written(item))];
}
