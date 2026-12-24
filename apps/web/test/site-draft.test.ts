/** Two editors of one invitation against a simulated server: latency, conflicts, lost replies. */
import { siteUpdateSchema, type SiteEditorDto } from '@wp/core/contracts/site';
import { normalizeSections } from '@wp/core/site/sections';
import { describe, expect, it } from 'vitest';
import { createDraft } from '../src/components/site/editor/draft-engine';
import {
  applyToState,
  followFaq,
  stateOf,
  type DraftState,
  type Patch,
} from '../src/components/site/editor/merge';

const MIDDLE = { x: 0.5, y: 0.5 };

/** `focal` stands for anything a later release puts on a photo: the engine must not lose it. */
const picture = (id: string, alt = '', focal = `focal-${id}`) => ({
  id,
  src: `/m/${id}`,
  width: 9,
  height: 9,
  widths: [9],
  alt,
  focal,
  focus: MIDDLE,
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
    media: { slots: { hero: picture('h') }, gallery: gallery.map((id) => picture(id)) },
  }) as unknown as SiteEditorDto;

const failure = (code: string) => new Error(code);
const code = (error: unknown) => (error as Error).message;

function random(seed: number) {
  let state = seed;
  const next = () => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return state / 2147483648;
  };
  return {
    chance: (p: number) => next() < p,
    below: (n: number) => Math.floor(next() * n),
    pick: <T>(list: readonly T[]) => list[Math.floor(next() * list.length)]!,
  };
}

interface Request {
  client: string;
  /** Runs on the server; the reply travels back separately, so others can write in between. */
  arrive: () => void;
  respond?: () => void;
}

/** The server with its real refusals, and a network that the test moves along by hand. */
function world(photos: string[]) {
  let now = site(photos);
  const queue: Request[] = [];
  const offline = new Set<string>();
  const writes: { client: string; before: DraftState; after: DraftState; meant: Intents }[] = [];
  /** What a tab meant at the moment it sends, to judge the write by when it arrives. */
  const intentions = new Map<string, () => Intents>();
  let lost: (client: string) => boolean = () => false;

  const write = (client: string, patch: Patch, meant: Intents = new Map()) => {
    const before = stateOf(now);
    const { slots, gallery, focus = {}, ...fields } = applyToState(before, patch);
    const chosen = (id: string) => ({ focus: focus[id] ?? MIDDLE });
    now = {
      ...now,
      ...fields,
      version: now.version + 1,
      media: {
        slots: Object.fromEntries(
          Object.entries(slots).map(([k, id]) => [k, { ...picture(id), ...chosen(id) }]),
        ),
        // What was sent is what is stored, extra fields included.
        gallery: (patch.gallery ?? gallery).map((entry) => ({
          ...picture(entry.id),
          focal: undefined as unknown as string,
          ...entry,
          ...chosen(entry.id),
        })),
      },
    } as unknown as SiteEditorDto;
    writes.push({ client, before, after: stateOf(now), meant });
    return now;
  };

  const apply = (client: string, version: number, patch: Patch, meant?: Intents) => {
    // A text the server will not take, to see that it does not hold up the rest.
    if (JSON.stringify(patch).includes('REFUSED')) throw failure('validation_failed');
    siteUpdateSchema.parse({
      version,
      ...patch,
      ...(patch.gallery && { gallery: patch.gallery.map(({ id, alt }) => ({ id, alt })) }),
    });
    if (version !== now.version) throw failure('stale_version');
    const present = new Set(now.media.gallery.map((image) => image.id));
    if (patch.gallery?.some(({ id }) => !present.has(id))) throw failure('not_found');
    // A point is taken only for a photograph the site shows once the patch is applied.
    const next = applyToState(stateOf(now), patch);
    const shown = new Set([...Object.values(next.slots), ...next.gallery.map((p) => p.id)]);
    if (Object.keys(patch.focus ?? {}).some((id) => !shown.has(id))) throw failure('not_found');
    return write(client, patch, meant);
  };

  const travel = <T>(client: string, job: () => T) =>
    new Promise<T>((resolve, reject) => {
      const request: Request = {
        client,
        arrive: () => {
          if (offline.has(client)) {
            request.respond = () => reject(failure('network'));
            return;
          }
          try {
            const result = job();
            const gone = lost(client);
            request.respond = () => (gone ? reject(failure('network')) : resolve(result));
          } catch (error) {
            request.respond = () => reject(error);
          }
        },
      };
      queue.push(request);
    });

  /** Moves one request a single step; false when nothing is on its way. */
  const step = (index = 0) => {
    const request = queue[index];
    if (!request) return false;
    if (!request.respond) request.arrive();
    else {
      queue.splice(index, 1);
      request.respond();
    }
    return true;
  };

  return {
    queue,
    offline,
    writes,
    intentions,
    step,
    loseReplies: (when: (client: string) => boolean) => void (lost = when),
    current: () => now,
    state: () => stateOf(now),
    put: (patch: Patch) => write('other', patch),
    upload: (client: string, id: string) =>
      travel(client, () => {
        const entry = { id, alt: '', focal: `focal-${id}` };
        const meant: Intents = new Map([[`photos.photo.${id}`, 'here']]);
        return write(client, { gallery: [...stateOf(now).gallery, entry] }, meant);
      }),
    ports: (client: string) => ({
      send: (version: number, patch: Patch) => {
        const sent = structuredClone(patch);
        const meant = intentions.get(client)?.();
        return travel(client, () => apply(client, version, sent, meant));
      },
      load: () => travel(client, () => now),
      isOutdated: (error: unknown) => ['stale_version', 'not_found'].includes(code(error)),
      isRefused: (error: unknown) => code(error) === 'validation_failed',
    }),
  };
}

type World = ReturnType<typeof world>;
/** Per value: what was typed; null for a removal. */
type Intents = Map<string, string | null>;
const tick = () => new Promise((resolve) => setImmediate(resolve));

/** Delivers everything on its way, in order. */
async function settle(api: World) {
  await tick();
  for (let i = 0; i < 200 && api.step(); i += 1) await tick();
  await tick();
}

function editor(api: World, name: string) {
  const draft = createDraft(api.current(), api.ports(name));
  /** As a panel does it: the patch is made from what is on the screen. */
  const text = (field: string, value: string, locale: 'uk' | 'pl' | 'en' = 'uk') => {
    const { content } = draft.snapshot().view;
    draft.change({ content: { ...content, [locale]: { ...content[locale], [field]: value } } });
  };
  const flush = () => draft.flush().catch(() => undefined);
  const save = async () => {
    const done = flush();
    await settle(api);
    await done;
  };
  return { draft, text, flush, save };
}

const ids = (state: DraftState) => state.gallery.map((entry) => entry.id);
const arrange = (...list: string[]) => ({ gallery: list.map((id) => ({ id, alt: '' })) });

describe('a partner saving while I type', () => {
  it('keeps every language of theirs when I type during the retry', async () => {
    const api = world([]);
    const me = editor(api, 'me');
    api.put({ content: { uk: { intro: 'їхнє', shareText: 'теж' }, pl: { intro: 'Ich' } } });
    me.text('transfer', 'перше');
    const saving = me.flush();
    // Refused as stale, then read again: the second request is now on its way.
    for (let i = 0; i < 4; i += 1) {
      await tick();
      api.step();
    }
    await tick();
    me.text('lodging', 'друге');
    await settle(api);
    await saving;
    await me.save();
    expect(api.state().content).toEqual({
      uk: { intro: 'їхнє', shareText: 'теж', transfer: 'перше', lodging: 'друге' },
      pl: { intro: 'Ich' },
    });
    expect(me.draft.snapshot()).toMatchObject({ status: 'saved', conflicts: [] });
  });

  it('keeps saving after they removed a photo and I reorder twice', async () => {
    const api = world(['a', 'b', 'c']);
    const me = editor(api, 'me');
    api.put(arrange('a', 'c'));
    me.draft.change(arrange('b', 'a', 'c'));
    const saving = me.flush();
    for (let i = 0; i < 4; i += 1) {
      await tick();
      api.step();
    }
    await tick();
    const shown = me.draft.snapshot().view.media.gallery.map(({ id, alt }) => ({ id, alt }));
    me.draft.change({ gallery: [...shown].reverse() });
    await settle(api);
    await saving;
    await me.save();
    me.text('intro', 'далі');
    await me.save();
    expect(ids(api.state()).sort()).toEqual(['a', 'c']);
    expect(api.state().content.uk?.intro).toBe('далі');
    expect(me.draft.snapshot().status).toBe('saved');
  });

  it('does not let an edit made on an outdated screen wipe their text', async () => {
    const api = world([]);
    const me = editor(api, 'me');
    const before = me.draft.snapshot();
    api.put({ content: { pl: { intro: 'Ich' } } });
    me.text('intro', 'моє');
    await me.save();
    me.draft.change(
      { content: { ...before.view.content, uk: { intro: 'моє', lead: 'ще' } } },
      before.state,
    );
    await me.save();
    expect(api.state().content).toEqual({ uk: { intro: 'моє', lead: 'ще' }, pl: { intro: 'Ich' } });
  });

  it('refuses a description of a photo they removed, and says so', async () => {
    const api = world(['a', 'b']);
    const me = editor(api, 'me');
    api.put(arrange('a'));
    me.draft.change({
      gallery: [
        { id: 'a', alt: '' },
        { id: 'b', alt: 'ми' },
      ],
    });
    await me.save();
    expect(me.draft.snapshot()).toMatchObject({ status: 'saved', dropped: ['photos'] });
  });

  it('carries unknown photo fields through', async () => {
    const api = world(['a', 'b']);
    const me = editor(api, 'me');
    me.draft.change(arrange('b', 'a'));
    await me.save();
    expect(api.state().gallery).toEqual([
      { id: 'b', alt: '', focal: 'focal-b' },
      { id: 'a', alt: '', focal: 'focal-a' },
    ]);
  });
});

describe('the status', () => {
  it('is not "saved" while a lost reply leaves the server unknown', async () => {
    const api = world([]);
    const me = editor(api, 'me');
    me.text('intro', 'було');
    await me.save();
    api.loseReplies(() => true);
    me.text('intro', 'стало');
    await me.save();
    api.loseReplies(() => false);
    // Taken back: the server holds "стало", whatever this tab last heard.
    me.text('intro', 'було');
    expect(me.draft.snapshot().status).not.toBe('saved');
    await me.save();
    expect(api.state().content.uk?.intro).toBe('було');
    expect(me.draft.snapshot()).toMatchObject({ status: 'saved', merged: false, conflicts: [] });
  });

  it('does not forget a value taken back after a lost reply and a partner’s write', async () => {
    const api = world([]);
    const me = editor(api, 'me');
    api.loseReplies(() => true);
    me.text('intro', 'моє');
    me.text('lead', 'ще');
    await me.save();
    api.loseReplies(() => false);
    api.put({ content: { uk: { intro: 'моє', lead: 'їхнє' } } });
    me.text('intro', '');
    await me.save();
    await me.save();
    expect(api.state().content.uk?.intro ?? '').toBe('');
    expect(me.draft.snapshot().status).toBe('saved');
    expect(me.draft.snapshot().merged).toBe(true);
  });

  it('saves the rest when the server refuses one field', async () => {
    const api = world([]);
    const me = editor(api, 'me');
    me.text('intro', 'REFUSED');
    me.draft.change({ envelopeEnabled: false });
    await me.save();
    expect(api.state().envelopeEnabled).toBe(false);
    expect(me.draft.snapshot().status).toBe('error');
    me.draft.change({ dressColors: ['#000001'] });
    await me.save();
    expect(api.state().dressColors).toEqual(['#000001']);
    me.text('intro', 'гаразд');
    await me.save();
    expect(api.state().content.uk?.intro).toBe('гаразд');
    expect(me.draft.snapshot().status).toBe('saved');
  });

  it('does not hold back what was typed over a refused value while it was on its way', async () => {
    const api = world([]);
    const me = editor(api, 'me');
    me.text('intro', 'REFUSED');
    const saving = me.flush();
    me.text('intro', 'гаразд');
    await settle(api);
    await saving;
    await me.save();
    expect(api.state().content.uk?.intro).toBe('гаразд');
    expect(me.draft.snapshot().status).toBe('saved');
  });

  it('does not repeat for ever a picture the server no longer has', async () => {
    const api = world(['a']);
    const me = editor(api, 'me');
    // Undoing a proposal can name a photo that was removed in the meantime.
    me.draft.change(arrange('gone', 'a'));
    me.text('intro', 'далі');
    await me.save();
    expect(api.state().content.uk?.intro).toBe('далі');
    expect(me.draft.snapshot().status).toBe('error');
    expect(api.queue).toEqual([]);
  });

  it('sends what is typed within the flush, for a page that is closing', async () => {
    const api = world([]);
    const me = editor(api, 'me');
    me.text('intro', 'перше');
    const saving = me.flush();
    // Nothing was awaited: the request is already out.
    expect(api.queue).toHaveLength(1);
    await settle(api);
    await saving;
    expect(api.state().content.uk).toEqual({ intro: 'перше' });
  });

  it('drops the notice of a merge after a quiet save, or when asked', async () => {
    const api = world([]);
    const me = editor(api, 'me');
    api.put({ envelopeEnabled: false });
    me.text('intro', 'а');
    await me.save();
    expect(me.draft.snapshot().merged).toBe(true);
    me.text('intro', 'б');
    await me.save();
    expect(me.draft.snapshot().merged).toBe(false);
    api.put({ tokens: { accent: '#111111' } });
    me.draft.change({ tokens: { accent: '#222222' } });
    await me.save();
    me.text('intro', 'в');
    await me.save();
    // Where both changed the same thing the notice waits to be read.
    expect(me.draft.snapshot()).toMatchObject({ merged: true, conflicts: ['style'] });
    me.draft.dismiss();
    expect(me.draft.snapshot()).toMatchObject({ merged: false, conflicts: [] });
  });
});

describe('the chosen point of a photograph', () => {
  const at = (x: number, y: number) => ({ x, y });
  const stored = (api: World) => api.state().focus;
  const shown = (draft: ReturnType<typeof editor>['draft']) => {
    const { slots, gallery } = draft.snapshot().view.media;
    return Object.fromEntries([...Object.values(slots), ...gallery].map((p) => [p!.id, p!.focus]));
  };

  it('is an edit like any other: shown at once, unsaved until the server has it', async () => {
    const api = world(['a']);
    const me = editor(api, 'me');
    me.draft.change({ focus: { a: at(0.2, 0.3) } });
    expect(me.draft.snapshot().status).toBe('dirty');
    expect(shown(me.draft).a).toEqual(at(0.2, 0.3));
    const saving = me.flush();
    // Sent at once, as a page that is closing needs.
    expect(api.queue).toHaveLength(1);
    expect(me.draft.snapshot().status).toBe('saving');
    await settle(api);
    await saving;
    expect(stored(api)).toMatchObject({ a: at(0.2, 0.3), h: MIDDLE });
    expect(me.draft.snapshot().status).toBe('saved');
  });

  it('waits while the network is away and is sent again', async () => {
    const api = world([]);
    const me = editor(api, 'me');
    api.offline.add('me');
    me.draft.change({ focus: { h: at(0.9, 0.1) } });
    await me.save();
    expect(me.draft.snapshot()).toMatchObject({ status: 'error', failures: 1 });
    expect(shown(me.draft).h).toEqual(at(0.9, 0.1));
    api.offline.clear();
    await me.save();
    expect(stored(api)).toMatchObject({ h: at(0.9, 0.1) });
    expect(me.draft.snapshot().status).toBe('saved');
  });

  it('keeps theirs for another photograph, and takes one whole point where both chose', async () => {
    const api = world(['a', 'b']);
    const me = editor(api, 'me');
    api.put({ focus: { a: at(0.1, 0.5), b: at(0.7, 0.7) } });
    me.draft.change({ focus: { a: at(0.5, 0.9) } });
    await me.save();
    // Never theirs across and mine down: that is a point nobody chose.
    expect(stored(api)).toMatchObject({ a: at(0.5, 0.9), b: at(0.7, 0.7) });
    expect(me.draft.snapshot()).toMatchObject({ status: 'saved', conflicts: ['photos'] });
    expect(shown(me.draft).b).toEqual(at(0.7, 0.7));
  });

  it('is dropped with a word when the partner removed the photograph', async () => {
    const api = world(['a', 'b']);
    const me = editor(api, 'me');
    api.put(arrange('a'));
    me.draft.change({ focus: { b: at(0.1, 0.1) } });
    await me.save();
    expect(me.draft.snapshot()).toMatchObject({ status: 'saved', dropped: ['photos'] });
    expect(api.queue).toEqual([]);
  });

  it('is forgotten with a photograph its own editor removes', async () => {
    const api = world(['a', 'b']);
    const me = editor(api, 'me');
    me.draft.change({ focus: { b: at(0.1, 0.1) } });
    me.draft.change(arrange('a'));
    await me.save();
    expect(ids(api.state())).toEqual(['a']);
    expect(me.draft.snapshot()).toMatchObject({ status: 'saved', dropped: [], conflicts: [] });
  });
});

describe('the list of questions on screen', () => {
  const pair = (question: string, answer: string) => ({ question, answer });

  it('takes a partner’s question in and keeps the half-written one', () => {
    const shown = [
      { ...pair('де?', 'тут'), key: 0 },
      { ...pair('коли', ''), key: 1 },
    ];
    expect(followFaq(shown, [pair('де?', 'тут'), pair('gdzie?', 'tu')])).toEqual([
      { ...pair('де?', 'тут'), key: 0 },
      { ...pair('gdzie?', 'tu'), key: 2 },
      { ...pair('коли', ''), key: 1 },
    ]);
  });

  it('stays as it is while the saved list says the same', () => {
    const shown = [{ ...pair('де? ', 'тут'), key: 0 }];
    expect(followFaq(shown, [pair('де?', 'тут')])).toBe(shown);
  });
});

// --- Random sessions --------------------------------------------------------------------------

const LANGUAGES = ['uk', 'pl', 'en'] as const;
const FIELDS = ['intro', 'lead', 'transfer', 'lodging'] as const;

const point = ({ x, y }: { x: number; y: number }) => `${x},${y}`;
const onSite = (state: DraftState) =>
  new Set([...Object.values(state.slots), ...state.gallery.map((photo) => photo.id)]);
/** The photograph a value hangs on, for values that go when it does. */
const photoOf = (key: string) => key.match(/^photos\.(?:alt|focus)\.(.+)$/)?.[1];

/** Every value that can be followed on its own, with the editor tab it belongs to. */
function atoms(state: DraftState) {
  const out = new Map<string, string>();
  for (const locale of LANGUAGES) {
    const { faq = [], ...texts } = state.content[locale] ?? {};
    for (const [field, value] of Object.entries(texts))
      // The greeting only ever carries what the server refuses, to see it hold nothing else up.
      if (field !== 'greeting') out.set(`texts.${locale}.${field}`, value as string);
    for (const item of faq) out.set(`texts.${locale}.faq.${item.question}`, item.answer);
  }
  if (state.tokens.accent) out.set('style.accent', state.tokens.accent);
  if (state.gift?.blikPhone) out.set('gift.blik', state.gift.blikPhone);
  if (state.photoAlbumUrl) out.set('sections.album', state.photoAlbumUrl);
  for (const photo of state.gallery) {
    out.set(`photos.photo.${photo.id}`, 'here');
    if (photo.alt) out.set(`photos.alt.${photo.id}`, photo.alt);
  }
  for (const id of onSite(state)) out.set(`photos.focus.${id}`, point(state.focus[id]!));
  return out;
}

async function session(seed: number) {
  const r = random(seed);
  const api = world(['a', 'b', 'c', 'd', 'e']);
  api.loseReplies(() => r.chance(0.04));
  let count = 0;
  let uploads = 0;

  const person = (name: string) => {
    const tab = editor(api, name);
    /** The newest value typed per atom that the server has not taken yet. */
    const open = new Map<string, string | null>();
    const typed = new Map<string, string>();
    const taken = new Set<string>();
    const told = new Set<string>();
    tab.draft.subscribe(() => {
      const { conflicts, dropped = [] } = tab.draft.snapshot();
      for (const area of [...conflicts, ...dropped]) told.add(area);
    });
    api.intentions.set(name, () => {
      // Once a merge has been announced, keeping the own value means sending it again.
      const out: Intents = new Map();
      const { conflicts, dropped } = tab.draft.snapshot();
      const areas = new Set<string>([...told, ...conflicts, ...dropped]);
      for (const [key, value] of typed) if (areas.has(key.split('.')[0]!)) out.set(key, value);
      for (const [key, value] of open) out.set(key, value);
      return out;
    });
    let screen = tab.draft.snapshot();
    const intend = (key: string, value: string | null) => {
      open.set(key, value);
      if (value !== null) typed.set(key, value);
    };

    const edit = () => {
      // Now and then the event comes from a screen drawn before the last merge.
      if (!r.chance(0.15)) screen = tab.draft.snapshot();
      const { view, state } = screen;
      const change = (patch: Patch) => tab.draft.change(patch, state);
      count += 1;
      const kind = r.below(14);
      if (kind >= 12) {
        const all = [...Object.values(view.media.slots), ...view.media.gallery];
        const { id } = r.pick(all)!;
        const focus = { x: r.below(1000) / 1000, y: (count % 1000) / 1000 };
        intend(`photos.focus.${id}`, point(focus));
        change({ focus: { [id]: focus } });
      } else if (kind < 6) {
        const locale = r.pick(LANGUAGES);
        const field = r.pick(FIELDS);
        const value = `${name}${count}`;
        intend(`texts.${locale}.${field}`, value);
        change({
          content: { ...view.content, [locale]: { ...view.content[locale], [field]: value } },
        });
      } else if (kind === 6) {
        const locale = r.pick(LANGUAGES);
        const faq = view.content[locale]?.faq ?? [];
        const put = (list: typeof faq) =>
          change({
            content: { ...view.content, [locale]: { ...view.content[locale], faq: list } },
          });
        const at = r.below(faq.length + 1);
        const old = faq[at];
        if (!old) {
          if (faq.length >= 6) return;
          const item = { question: `q${name}${count}`, answer: `a${name}${count}` };
          intend(`texts.${locale}.faq.${item.question}`, item.answer);
          put([...faq, item]);
        } else if (r.chance(0.6)) {
          const answer = `a${name}${count}`;
          intend(`texts.${locale}.faq.${old.question}`, answer);
          put(faq.map((item, i) => (i === at ? { ...item, answer } : item)));
        } else {
          intend(`texts.${locale}.faq.${old.question}`, null);
          put(faq.filter((_, i) => i !== at));
        }
      } else if (kind === 7) {
        const accent = `#${String(100000 + count)}`;
        intend('style.accent', accent);
        change({ tokens: { ...view.tokens, accent } });
      } else if (kind === 8) {
        const blik = `+485000${String(10000 + count)}`;
        intend('gift.blik', blik);
        change({ gift: { ...view.gift, blikPhone: blik } });
      } else if (kind === 9) {
        const album = `https://photos.example.test/${count}`;
        intend('sections.album', album);
        change({ photoAlbumUrl: album });
      } else {
        const list = view.media.gallery.map(({ id, alt }) => ({ id, alt }));
        if (!list.length) return;
        const at = r.below(list.length);
        const { id } = list[at]!;
        const what = r.below(3);
        if (what === 0) {
          const value = `${name}${count}`;
          intend(`photos.alt.${id}`, value);
          change({ gallery: list.map((p, i) => (i === at ? { id, alt: value } : p)) });
        } else if (what === 1 && list.length > 2) {
          intend(`photos.photo.${id}`, null);
          change({ gallery: list.filter((_, i) => i !== at) });
        } else {
          list.unshift(...list.splice(at, 1));
          change({ gallery: list });
        }
      }
    };

    const upload = () => {
      uploads += 1;
      const id = `u${uploads}`;
      // Not something typed: an upload that fails says so itself.
      open.set(`photos.photo.${id}`, 'here');
      void tab.draft
        .run(() => api.upload(name, id))
        .catch(() => void (open.get(`photos.photo.${id}`) && open.delete(`photos.photo.${id}`)));
    };

    return { ...tab, name, open, typed, taken, told, edit, upload };
  };

  const people = [person('a'), person('b')];
  const problems: string[] = [];
  const removed = () => {
    const live = onSite(api.state());
    return (key: string) => {
      const id = photoOf(key);
      return id !== undefined && !live.has(id);
    };
  };

  /** What each write did to what was there: nothing may change that its writer did not mean. */
  let checked = 0;
  const removedOwn = new Set<string>();
  const audit = () => {
    for (; checked < api.writes.length; checked += 1) {
      const { client, before, after, meant } = api.writes[checked]!;
      const who = people.find((p) => p.name === client);
      if (!who) continue;
      const [was, now] = [atoms(before), atoms(after)];
      const photos = onSite(after);
      for (const key of new Set([...was.keys(), ...now.keys()])) {
        const value = now.get(key) ?? null;
        if (was.get(key) === now.get(key)) continue;
        const id = photoOf(key);
        if (id && !photos.has(id)) continue;
        // A photograph arrives with its point: the upload asked for both.
        if (id && !was.has(key) && meant.get(`photos.photo.${id}`) === 'here') continue;
        if (!(meant.has(key) && meant.get(key) === value))
          problems.push(`${client} changed ${key} from ${was.get(key)} to ${value} unasked`);
      }
      for (const [key, value] of who.open) {
        if ((now.get(key) ?? null) !== value) continue;
        who.open.delete(key);
        who.taken.add(`${key}=${value}`);
        if (value === null) removedOwn.add(`${who.name} ${key}`);
      }
      if (after.gallery.some((photo) => !(photo as { focal?: string }).focal))
        problems.push(`${client} lost a photo field`);
    }
  };

  const honest = (who: (typeof people)[number]) => {
    if (who.draft.snapshot().status !== 'saved') return;
    const held = atoms(api.state());
    const gone = removed();
    for (const [key, value] of who.open) {
      if ((held.get(key) ?? null) === value || gone(key) || who.told.has(key.split('.')[0]!))
        continue;
      // An upload still on its way has not been "typed".
      if (key.startsWith('photos.photo.') && value === 'here') continue;
      problems.push(`${who.name} says saved, ${key}=${value} is not on the server`);
    }
  };

  for (let step = 0; step < 90; step += 1) {
    const who = r.pick(people);
    const roll = r.below(100);
    if (roll < 32) who.edit();
    else if (roll < 42) void who.flush();
    else if (roll < 44) who.upload();
    else if (roll < 48) {
      if (!api.offline.delete(who.name)) api.offline.add(who.name);
    } else if (roll < 49) who.draft.dismiss();
    else if (roll < 51) void who.flush();
    else if (roll < 53) void who.draft.refresh().catch(() => undefined);
    else if (roll < 54) void who.draft.retry().catch(() => undefined);
    else if (roll < 55) who.text('greeting', r.chance(0.5) ? 'REFUSED' : '');
    else if (api.queue.length) api.step(r.below(api.queue.length));
    await tick();
    audit();
    people.forEach(honest);
  }

  // The network heals and both save: nothing may stay stuck.
  api.offline.clear();
  api.loseReplies(() => false);
  await settle(api);
  // Whatever the server refused is put right.
  for (const who of people) {
    for (const locale of LANGUAGES) {
      if (who.draft.snapshot().view.content[locale]?.greeting) who.text('greeting', '', locale);
    }
  }
  for (let round = 0; round < 4; round += 1) {
    for (const who of people) {
      await who.save();
      audit();
      honest(who);
    }
  }
  for (const who of people) {
    const done = who.draft.refresh().catch(() => undefined);
    await settle(api);
    await done;
    const { status, state } = who.draft.snapshot();
    if (status !== 'saved') problems.push(`${who.name} stuck as ${status}`);
    const [mine, theirs] = [atoms(state), atoms(api.state())];
    for (const key of new Set([...mine.keys(), ...theirs.keys()]))
      if (mine.get(key) !== theirs.get(key))
        problems.push(`${who.name} differs at ${key}: ${mine.get(key)} / ${theirs.get(key)}`);
    const gone = removed();
    for (const [key, value] of who.typed) {
      if (who.taken.has(`${key}=${value}`) || who.told.has(key.split('.')[0]!)) continue;
      // Superseded by a removal of their own, or the photo itself is gone.
      if (who.open.get(key) === null || removedOwn.has(`${who.name} ${key}`) || gone(key)) continue;
      if ((theirs.get(key) ?? null) === value) continue;
      problems.push(`${who.name} lost ${key}=${value} without a word`);
    }
  }
  return problems;
}

describe('random sessions of two editors', () => {
  it('lose nothing silently, wipe nothing, converge and never jam', async () => {
    const failed: string[] = [];
    for (let seed = 1; seed <= 400 && failed.length < 8; seed += 1) {
      const problems = await session(seed);
      if (problems.length) failed.push(`seed ${seed}: ${problems.slice(0, 3).join('; ')}`);
    }
    expect(failed).toEqual([]);
  }, 20_000);
});
