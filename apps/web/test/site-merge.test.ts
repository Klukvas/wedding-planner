import { siteUpdateSchema, type SiteEditorDto } from '@wp/core/contracts/site';
import { normalizeSections } from '@wp/core/site/sections';
import { describe, expect, it } from 'vitest';
import { createDraft } from '../src/components/site/editor/draft-engine';
import {
  applyToState,
  rebaseState,
  stateOf,
  undoPatch,
  type DraftState,
  type Patch,
} from '../src/components/site/editor/merge';

const picture = (id: string, alt = '') => ({
  id,
  src: `/m/${id}`,
  width: 9,
  height: 9,
  widths: [9],
  alt,
});

const site = (gallery: string[] = []) =>
  ({
    version: 1,
    templateKey: 'olive',
    tokens: {},
    content: {},
    sections: normalizeSections([]),
    dressColors: [],
    gift: null,
    photoAlbumUrl: null,
    envelopeEnabled: true,
    media: { slots: {}, gallery: gallery.map((id) => picture(id)) },
  }) as unknown as SiteEditorDto;

/** A server with the same two refusals as the real one, shared by both tabs. */
function server(initial: SiteEditorDto) {
  let now = initial;
  const files = new Set(initial.media.gallery.map((image) => image.id));
  const write = (patch: Patch) => {
    const next = applyToState(stateOf(now), patch);
    const { slots, gallery, ...fields } = next;
    now = {
      ...now,
      ...fields,
      version: now.version + 1,
      media: {
        slots: Object.fromEntries(Object.entries(slots).map(([k, id]) => [k, picture(id)])),
        gallery: gallery.map(({ id, alt }) => picture(id, alt)),
      },
    };
    return now;
  };
  return {
    current: () => now,
    upload(id: string) {
      files.add(id);
      return write({ gallery: [...stateOf(now).gallery, { id, alt: '' }] });
    },
    ports: () => ({
      load: async () => now,
      isOutdated: (error: unknown) =>
        ['stale_version', 'not_found'].includes((error as Error).message),
      isRefused: () => false,
      send: async (version: number, patch: Patch) => {
        siteUpdateSchema.parse({ version, ...patch });
        if (version !== now.version) throw new Error('stale_version');
        const present = new Set(now.media.gallery.map((image) => image.id));
        if (patch.gallery?.some(({ id }) => !files.has(id) || !present.has(id))) {
          throw new Error('not_found');
        }
        return write(patch);
      },
    }),
  };
}

const ids = (dto: SiteEditorDto) => dto.media.gallery.map((image) => image.id);
const arrange = (...list: string[]) => ({ gallery: list.map((id) => ({ id, alt: '' })) });

describe('two tabs', () => {
  it('keeps a photo uploaded elsewhere when the gallery is reordered', async () => {
    const api = server(site(['a', 'b']));
    const tab = createDraft(api.current(), api.ports());
    api.upload('c');
    tab.change(arrange('b', 'a'));
    await tab.flush();
    expect(ids(api.current())).toEqual(['b', 'a', 'c']);
    expect(tab.snapshot()).toMatchObject({ status: 'saved', merged: true, conflicts: [] });
  });

  it('saves past a photo deleted elsewhere, and what comes after', async () => {
    const api = server(site(['a', 'b', 'c']));
    const first = createDraft(api.current(), api.ports());
    const second = createDraft(api.current(), api.ports());
    second.change(arrange('a', 'c'));
    await second.flush();
    first.change(arrange('c', 'b', 'a'));
    await first.flush();
    first.change({ envelopeEnabled: false });
    await first.flush();
    expect(ids(api.current())).toEqual(['c', 'a']);
    expect(api.current().envelopeEnabled).toBe(false);
    expect(first.snapshot().status).toBe('saved');
  });

  it('keeps an upload that finished while a reorder was being made', async () => {
    const api = server(site(['a', 'b']));
    const tab = createDraft(api.current(), api.ports());
    let finish!: () => void;
    const uploading = tab.run(
      () => new Promise((resolve) => (finish = () => resolve(api.upload('c')))),
    );
    await new Promise((resolve) => setTimeout(resolve));
    tab.change(arrange('b', 'a'));
    finish();
    await uploading;
    await tab.flush();
    expect(ids(api.current())).toEqual(['b', 'a', 'c']);
  });

  it('says where both changed the same thing', async () => {
    const api = server(site());
    const first = createDraft(api.current(), api.ports());
    const second = createDraft(api.current(), api.ports());
    second.change({ tokens: { accent: '#111111' }, gift: { blikPhone: '+48500000001' } });
    await second.flush();
    first.change({
      tokens: { accent: '#222222', ink: '#333333' },
      gift: { monoJarUrl: 'https://send.monobank.ua/jar/abcd1234' },
    });
    await first.flush();
    expect(api.current().tokens).toEqual({ accent: '#222222', ink: '#333333' });
    expect(api.current().gift).toEqual({
      blikPhone: '+48500000001',
      monoJarUrl: 'https://send.monobank.ua/jar/abcd1234',
    });
    expect(first.snapshot().conflicts).toEqual(['style']);
  });

  it('does not take its own trimmed text for somebody else’s', async () => {
    const api = server(site());
    const tab = createDraft(api.current(), api.ports());
    tab.change({ content: { uk: { lead: 'Чекаємо ' } } });
    const saving = tab.flush();
    tab.change({ content: { uk: { lead: 'Чекаємо вас' } } });
    await saving;
    await tab.flush();
    expect(api.current().content.uk?.lead).toBe('Чекаємо вас');
    expect(tab.snapshot()).toMatchObject({ merged: false, conflicts: [] });
  });
});

// --- Random pairs of edits ------------------------------------------------------------------

function random(seed: number) {
  let state = seed;
  const next = () => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return state / 2147483648;
  };
  return {
    chance: (p: number) => next() < p,
    pick: <T>(list: readonly T[]) => list[Math.floor(next() * list.length)]!,
    shuffle: <T>(list: T[]) => {
      for (let i = list.length - 1; i > 0; i -= 1) {
        const j = Math.floor(next() * (i + 1));
        [list[i], list[j]] = [list[j]!, list[i]!];
      }
      return list;
    },
  };
}
type Random = ReturnType<typeof random>;

const PHOTOS = ['a', 'b', 'c', 'd', 'e'];
const COLORS = ['#000001', '#000002', '#000003'];

function start(r: Random): DraftState {
  return {
    ...stateOf(site(PHOTOS.filter(() => r.chance(0.6)))),
    tokens: r.chance(0.5) ? { accent: '#100000' } : {},
    content: { uk: { lead: 'вступ', faq: [{ question: 'q1', answer: 'a1' }] } },
    dressColors: COLORS.filter(() => r.chance(0.5)),
    gift: r.chance(0.5) ? { blikPhone: '+48500000000' } : null,
    slots: r.chance(0.5) ? { hero: 'h0' } : {},
  };
}

/** A few changes as one tab would make them; `tag` keeps the two sides' new values apart. */
function edit(r: Random, from: DraftState, tag: string): Patch {
  const patch: Patch = {};
  if (r.chance(0.2)) patch.templateKey = r.pick(['letter', 'ticket'] as const);
  if (r.chance(0.3))
    patch.tokens = { ...from.tokens, [r.pick(['accent', 'ink', 'bg'])]: `#${tag}00000` };
  if (r.chance(0.5)) {
    const uk = { ...from.content.uk };
    if (r.chance(0.5)) uk.lead = `${tag} lead`;
    if (r.chance(0.3)) uk.story = `${tag} story`;
    if (r.chance(0.3)) uk.faq = [...(uk.faq ?? []), { question: `${tag}q`, answer: `${tag}a` }];
    patch.content = { ...from.content, uk };
  }
  if (r.chance(0.3)) {
    patch.sections = from.sections.map((s) => (r.chance(0.2) ? { ...s, enabled: !s.enabled } : s));
    if (r.chance(0.3)) patch.sections = r.shuffle([...patch.sections]);
  }
  if (r.chance(0.4)) {
    const kept = from.dressColors.filter(() => r.chance(0.7));
    patch.dressColors = r.chance(0.5) ? [...kept, `#${tag}${tag}${tag}${tag}${tag}${tag}`] : kept;
  }
  if (r.chance(0.3)) {
    patch.gift = {
      ...from.gift,
      ...(r.chance(0.5) ? { blikPhone: `+4850000000${tag}` } : null),
      ...(r.chance(0.5) ? { monoJarUrl: `https://send.monobank.ua/jar/abcd${tag}` } : null),
    };
  }
  if (r.chance(0.3)) patch.envelopeEnabled = false;
  if (r.chance(0.3)) patch.slots = { hero: r.chance(0.5) ? null : `h${tag}` };
  if (r.chance(0.6)) {
    let gallery = from.gallery.filter(() => r.chance(0.8));
    if (r.chance(0.4)) gallery = r.shuffle([...gallery]);
    patch.gallery = gallery.map((p) => (r.chance(0.2) ? { id: p.id, alt: `${tag} alt` } : p));
  }
  return patch;
}

/** Every independently editable value, so "who changed what" can be asked one at a time. */
function atoms(state: DraftState): Map<string, string> {
  const out = new Map<string, string>();
  const put = (key: string, value: unknown) => {
    if (value !== undefined && value !== null) out.set(key, JSON.stringify(value));
  };
  put('templateKey', state.templateKey);
  put('envelope', state.envelopeEnabled);
  for (const [k, v] of Object.entries(state.tokens)) put(`tokens.${k}`, v);
  const { faq = [], ...texts } = state.content.uk ?? {};
  for (const [k, v] of Object.entries(texts)) put(`text.${k}`, v);
  for (const item of faq) put(`faq.${item.question}`, item.answer);
  for (const s of state.sections) put(`section.${s.key}`, s.enabled);
  for (const color of state.dressColors) put(`color.${color}`, true);
  for (const [k, v] of Object.entries(state.gift ?? {})) put(`gift.${k}`, v);
  for (const [k, v] of Object.entries(state.slots)) put(`slot.${k}`, v);
  for (const p of state.gallery) {
    put(`photo.${p.id}`, true);
    put(`alt.${p.id}`, p.alt);
  }
  return out;
}

describe('any two edits', () => {
  it('loses no value silently and sends only pictures that still exist', () => {
    for (let seed = 1; seed <= 3000; seed += 1) {
      const r = random(seed);
      const base = start(r);
      const theirs = applyToState(base, edit(r, base, '1'));
      const mine = edit(r, base, '2');
      const { patch, conflicts } = rebaseState(base, theirs, mine);
      const result = applyToState(theirs, patch);
      expect(() => siteUpdateSchema.parse({ version: 1, ...patch })).not.toThrow();

      const [was, there, here, out] = [base, theirs, applyToState(base, mine), result].map(atoms);
      const keys = new Set([...was!.keys(), ...there!.keys(), ...here!.keys(), ...out!.keys()]);
      for (const key of keys) {
        const [b, t, m, o] = [was!.get(key), there!.get(key), here!.get(key), out!.get(key)];
        const context = `seed ${seed}, ${key}: ${b} -> theirs ${t}, mine ${m}, result ${o}`;
        const photo = key.match(/^alt\.(.+)$/)?.[1];
        // The description of a removed picture goes with the picture.
        if (photo && !out!.has(`photo.${photo}`)) continue;
        if (m === b) expect(o, context).toBe(t);
        else if (t === b) expect(o, context).toBe(m);
        else if (t === m) expect(o, context).toBe(t);
        // Removed on one side stays removed; otherwise the own value wins and is reported.
        else if (o !== m) expect(conflicts.length, context).toBeGreaterThan(0);
      }
      const present = new Set(theirs.gallery.map((p) => p.id));
      for (const { id } of result.gallery) expect(present.has(id), `seed ${seed}`).toBe(true);
    }
    // 3000 fixed cases take a second or two; a busy machine needs more than the default limit.
  }, 30_000);
});

describe('taking a proposal back', () => {
  it('restores what it replaced and leaves later edits alone', () => {
    const before = stateOf(site(['a']));
    before.content = { uk: { intro: 'наше', lead: 'наші слова' } };
    const applied: Patch = {
      tokens: { accent: '#123456' },
      content: { uk: { intro: 'з пропозиції', lead: 'з пропозиції' } },
    };
    const now = applyToState(before, applied);
    now.content = { uk: { intro: 'з пропозиції', lead: 'дописали', story: 'нова' } };
    const back = applyToState(now, undoPatch(now, before, applied));
    expect(back.tokens).toEqual({});
    expect(back.content).toEqual({ uk: { intro: 'наше', lead: 'дописали', story: 'нова' } });
  });
});
