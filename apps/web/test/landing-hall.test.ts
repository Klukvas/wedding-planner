import { LOCALES, type Locale } from '@wp/config/locales';
import { PLAN_SEED } from '@wp/config/plans';
import { findCollisions, maxSeats, outOfHall } from '@wp/core/floor';
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import css from '../src/components/landing/hall-drawing.module.css';
import seatCss from '../src/components/landing/hall-seats.module.css';
import { HallDrawing, HallLegend, type HallWords } from '../src/components/landing/hall-drawing.js';
import * as scene from '../src/components/landing/hall-scene.js';
import { Play } from '../src/components/landing/play.js';
import {
  buttonLabel,
  INITIAL,
  playReducer,
  stageAttributes,
  type PlayState,
} from '../src/components/landing/play-state.js';
import en from '../../../messages/en/landing.json';
import pl from '../../../messages/pl/landing.json';
import uk from '../../../messages/uk/landing.json';

// The app's path alias is not set up for the test runner.
vi.mock('@/components/ui/cx', () => import('../src/components/ui/cx.js'));
vi.mock('@/components/ui/button', () => import('../src/components/ui/button.js'));

const { CHAIR_RADIUS, CHIP_HEIGHT, chipWidth, COUPLE_NAMES, DANCE_FLOOR, FAMILY_CHAIRS } = scene;
const { FAMILY_CHIP, FAMILY_OFFSET, HALL, ORDER, orderOf, s, STAGE, startOf, TABLES } = scene;
const { textEm, TIMES, VIEW, WALL_TIMES, WALLS } = scene;

const messages = { uk, pl, en };

const wordsOf = (locale: Locale): HallWords => {
  const { hall, sample } = messages[locale];
  const { people } = hall.drawing;
  return {
    stage: hall.drawing.stage,
    danceFloor: hall.drawing.danceFloor,
    family: hall.drawing.family,
    couple: [sample.first, sample.second],
    people: [people.one, people.two, people.three, people.four],
  };
};

const markup = (locale: Locale) =>
  renderToStaticMarkup(createElement(HallDrawing, { locale, words: wordsOf(locale) }));

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
/** The drawing's stylesheets: the plan's own and its chairs'. */
const sheet = ['hall-drawing', 'hall-seats']
  .map((name) => read(`../src/components/landing/${name}.module.css`))
  .join('\n');
const tokens = read('../src/styles/tokens.css');

/** Seconds of a CSS time, a design token resolved through the tokens file. */
function seconds(value: string): number {
  const token = /^var\((--[\w-]+)\)$/.exec(value)?.[1];
  if (token) return seconds(new RegExp(`${token}:\\s*([^;]+);`).exec(tokens)![1]!.trim());
  const [, amount, unit] = /^([\d.]+)(ms|s)$/.exec(value)!;
  return Number(amount) / (unit === 'ms' ? 1000 : 1);
}

/** What the running drawing animates: each selector and the duration its rule gives. */
const RUN_RULES = new Map(
  [...sheet.matchAll(/\[data-state='run'\] ([^{]+?) \{[^}]*?animation: [\w-]+ (\S+)/g)].map(
    ([, selector, time]) => [selector!, time!],
  ),
);
const duration = (selector: string): number => seconds(RUN_RULES.get(selector)!);

describe('landing hall scene', () => {
  const elements = [
    { ...STAGE, id: 'stage' },
    { ...DANCE_FLOOR, id: 'dance' },
    ...TABLES.map((t) => ({ ...t.element, id: t.id })),
  ];

  it('is a valid plan of the free plan: inside the hall, nothing collides, five tables', () => {
    expect(findCollisions(elements)).toEqual([]);
    for (const element of elements) expect(outOfHall(element, HALL)).toEqual([]);
    const free = PLAN_SEED.find((p) => p.key === 'couple_free')!;
    expect(TABLES).toHaveLength(free.limits.maxTables!);
    for (const { element } of TABLES)
      expect(element.seatCount).toBeLessThanOrEqual(maxSeats(element));
  });

  it('seats 35 guests first and the family of four after, 39 of 42', () => {
    const chairs = TABLES.flatMap((t) => t.chairs);
    expect(chairs).toHaveLength(42);
    expect(chairs.filter((c) => c.seated)).toHaveLength(35);
    expect(chairs.filter((c) => c.family)).toHaveLength(4);
    const counts = TABLES.map((t) => `${t.chairs.filter((c) => c.seated || c.family).length}`);
    expect(counts).toEqual(['6', '8', '7', '9', '9']);
  });

  it('gives the family four adjacent chairs at table 5 that are free until it arrives', () => {
    const indices = FAMILY_CHAIRS.map((c) => c.index);
    expect(TABLES.find((t) => t.id === 't5')!.chairs.filter((c) => c.family)).toEqual(
      FAMILY_CHAIRS,
    );
    expect(indices).toEqual([3, 4, 5, 6]);
    for (const chair of FAMILY_CHAIRS) expect(chair.seated).toBe(false);
  });

  it('starts the family in the strip under the hall and inside the drawing', () => {
    for (const chair of FAMILY_CHAIRS) {
      const y = chair.y + FAMILY_OFFSET;
      expect(y - CHAIR_RADIUS).toBeGreaterThan(HALL.heightCm);
      expect(y + CHAIR_RADIUS).toBeLessThan(VIEW.y + VIEW.height);
    }
  });

  it('carries the family chip under the dots, clear of every label, in every language', () => {
    // Above the largest text size (58 units, under 360 px); the walls are 10 units thick there.
    const phoneText = 64;
    const wall = 5;
    const t1 = TABLES.find((t) => t.id === 't1')!;
    const t1Right = Math.max(...t1.chairs.map((c) => c.x)) + CHAIR_RADIUS;
    const dotsBottom = Math.max(...FAMILY_CHAIRS.map((c) => c.y)) + CHAIR_RADIUS;
    for (const locale of LOCALES) {
      const width = (chipWidth(wordsOf(locale).family) * phoneText) / 100;
      const height = (CHIP_HEIGHT * phoneText) / 100;
      const [left, right] = [FAMILY_CHIP.x - width / 2, FAMILY_CHIP.x + width / 2];
      expect(left, locale).toBeGreaterThan(t1Right);
      expect(right, locale).toBeLessThan(HALL.widthCm - wall);
      expect(FAMILY_CHIP.y, locale).toBeGreaterThan(dotsBottom);
      // Seated, it is inside the hall; waiting, it is inside the drawing.
      expect(FAMILY_CHIP.y + height, locale).toBeLessThan(HALL.heightCm - wall);
      expect(FAMILY_CHIP.y + height + FAMILY_OFFSET, locale).toBeLessThan(VIEW.y + VIEW.height);
    }
    // The four names under the table come only once the chip has gone.
    expect(TIMES.names).toBeGreaterThanOrEqual(TIMES.chipOut + duration('.chipOut'));
  });

  it('keeps the family chip readable for about two seconds, until the four have sat down', () => {
    const shown = TIMES.familyIn + duration('.familyIn') / 2;
    const seated = TIMES.familyMove + duration('.familyMove');
    expect(TIMES.chipOut).toBeGreaterThanOrEqual(seated);
    expect(TIMES.chipOut + duration('.chipOut') / 4 - shown).toBeGreaterThanOrEqual(1.9);
  });

  it('puts each of the couple over a chair of table 1, clear of the dance floor and each other', () => {
    const t1 = TABLES.find((t) => t.id === 't1')!;
    const floorBottom = DANCE_FLOOR.y + DANCE_FLOOR.h / 2;
    // Names show from 900 px, where the text is 24 plan units at most; capitals rise ~0.72 em.
    const nameText = 24;
    for (const name of COUPLE_NAMES) {
      const chair = t1.chairs.find((c) => c.index === name.seat)!;
      expect(chair.y).toBeLessThan(t1.element.y);
      expect(name.x).toBe(chair.x);
      expect(name.y).toBeLessThan(chair.y - CHAIR_RADIUS);
      expect(name.y - nameText * 0.72).toBeGreaterThan(floorBottom + 20);
    }
    const [left, right] = COUPLE_NAMES;
    for (const locale of LOCALES) {
      const [one, two] = wordsOf(locale).couple.map((n) => (textEm(n) * nameText) / 2);
      expect(left!.x + one! + 16, locale).toBeLessThan(right!.x - two!);
    }
  });

  it('draws the walls at one pen speed with no pause at the corners, in about two seconds', () => {
    expect(WALLS.map((w) => w.length)).toEqual([1600, 1100, 1600, 1100]);
    WALL_TIMES.forEach((time, i) => {
      if (i > 0) expect(time.at).toBeCloseTo(WALL_TIMES[i - 1]!.at + WALL_TIMES[i - 1]!.for, 9);
      expect(time.for / WALLS[i]!.length).toBeCloseTo(TIMES.walls / 5400, 9);
    });
  });

  it('runs in order for about ten seconds, and its clock outlasts every step', () => {
    const last = ORDER.length - 1;
    expect(startOf(TIMES.table, 0)).toBeGreaterThan(TIMES.stage);
    expect(startOf(TIMES.chair, 0)).toBeGreaterThan(startOf(TIMES.table, 0));
    expect(startOf(TIMES.guest, 0)).toBeGreaterThan(startOf(TIMES.chair, last, 8));
    expect(TIMES.familyIn).toBeGreaterThan(startOf(TIMES.guest, last, 8));
    expect(TIMES.familyMove).toBeGreaterThan(TIMES.familyIn);
    expect(Math.abs(TIMES.end - 9.75)).toBeLessThanOrEqual(0.75);
    // The last start of each animated rule; walls and floor last as long as the scene says (--for).
    const starts: Record<string, number> = {
      '.walls > *': WALL_TIMES.at(-1)!.at + WALL_TIMES.at(-1)!.for,
      '.fade': TIMES.fill.at + TIMES.fill.for,
      '.settle': Math.max(TIMES.danceFloor, startOf(TIMES.table, last)),
      '.land': WALL_TIMES[0]!.for + WALL_TIMES[1]!.for,
      ':is(.chairs, .guests) > *': Math.max(
        ...TABLES.flatMap((t) => [
          startOf(TIMES.chair, orderOf(t.id), t.chairs.length - 1),
          startOf(TIMES.guest, orderOf(t.id), t.chairs.filter((c) => c.seated).length - 1),
        ]),
      ),
      '.count': startOf(TIMES.count, last),
      '.names': Math.max(TIMES.names, startOf(TIMES.guest, orderOf('t1'))),
      '.familyIn': TIMES.familyIn,
      '.familyMove': TIMES.familyMove,
      '.chipOut': TIMES.chipOut,
    };
    // Every animated rule is accounted for, and the clock is the one that marks the end.
    expect([...RUN_RULES.keys()].sort()).toEqual([...Object.keys(starts), '.clock'].sort());
    expect(RUN_RULES.get('.clock')).toBe('var(--end)');
    for (const [selector, start] of Object.entries(starts)) {
      const own = RUN_RULES.get(selector) === 'var(--for)' ? 0 : duration(selector);
      expect(TIMES.end, selector).toBeGreaterThanOrEqual(start + own - 1e-9);
    }
  });
});

describe('landing hall drawing', () => {
  it.each(LOCALES)('renders the finished plan in %s, hidden from screen readers', (locale) => {
    const html = markup(locale);
    expect(html).toMatch(/^<svg[^>]*aria-hidden="true"/);
    expect(html).toContain(`width="${VIEW.width}" height="${VIEW.height}"`);
    expect(html).not.toContain('data-state');
    const words = wordsOf(locale);
    for (const text of [words.stage, words.danceFloor, words.family, ...words.couple]) {
      expect(html).toContain(text);
    }
    const metres = new Intl.NumberFormat(locale, { style: 'unit', unit: 'meter' });
    expect(html).toContain(metres.format(16));
    expect(html).toContain(metres.format(11));
  });

  it('names the family by first name and initial, and escapes every word it writes', () => {
    expect(markup('uk')).toContain('Соломія К.');
    expect(markup('pl')).toContain('Piotr N.');
    expect(markup('en')).toContain('Isla S.');
    const words = { ...wordsOf('en'), stage: '<b>&"' };
    const html = renderToStaticMarkup(createElement(HallDrawing, { locale: 'en', words }));
    expect(html).toContain('&#60;b&#62;&#38;&#34;');
  });

  it('never animates a node that has a transform attribute', () => {
    const tags = markup('en').match(/<[a-z]+\b[^>]*>/g) ?? [];
    const positioned = tags.filter((tag) => tag.includes(' transform="'));
    expect(positioned.length).toBeGreaterThan(0);
    // Classes the running drawing animates, or whose children it animates.
    const classes = { ...css, ...seatCss };
    const animated = [...RUN_RULES.keys()].flatMap((rule) =>
      [...rule.matchAll(/\.(\w+)/g)].map(([, name]) => classes[name!]),
    );
    expect(animated.length).toBeGreaterThan(8);
    for (const tag of positioned) {
      const own = tag.match(/class="([^"]*)"/)?.[1]?.split(' ') ?? [];
      expect(
        own.filter((name) => animated.includes(name)),
        tag,
      ).toEqual([]);
    }
  });

  it('draws four walls with a unit path length, one clock and the counts of every table', () => {
    const html = markup('en');
    expect(html.match(/pathLength="1"/g)).toHaveLength(4);
    expect(html.match(/data-clock=""/g)).toHaveLength(1);
    for (const count of ['6/6', '8/9', '7/9', '9/9']) expect(html).toContain(`>${count}<`);
    expect(sheet.match(/\n\.walls \{[^}]*\}/)![0]).not.toContain('vector-effect');
  });

  it('gives each chair the time of its table and place, and no time of its own', () => {
    const group = /<g class="([^"]+)" style="--at:([\d.]+s);--seat:([\d.]+s)">(.*?)<\/g>/g;
    const circle = /<circle cx="[^"]+" cy="[^"]+" r="\d+"\/>/g;
    const found = [...markup('en').matchAll(group)].map(
      ([, name, at, seat, body]) => `${name} ${at} ${seat} ${body!.match(circle)?.length}`,
    );
    const expected = TABLES.flatMap(({ id, chairs }) => {
      const at = (wave: scene.Wave) => `${s(startOf(wave, orderOf(id)))} ${s(wave.seat ?? 0)}`;
      const seated = chairs.filter((c) => c.seated).length;
      return [
        `${seatCss.chairs} ${at(TIMES.chair)} ${chairs.length}`,
        `${seatCss.guests} ${at(TIMES.guest)} ${seated}`,
      ];
    });
    expect(found).toEqual(expected);
    // Seats in index order, each place counted by a rule of the stylesheet.
    for (const { chairs } of TABLES) expect(chairs.map((c) => c.index)).toEqual([...chairs.keys()]);
    const places = [...sheet.matchAll(/> :nth-child\((\d+)\) \{\s*--i: (\d+);/g)];
    for (const [, nth, i] of places) expect(Number(i)).toBe(Number(nth) - 1);
    expect(places.length + 1).toBe(Math.max(...TABLES.map((t) => t.chairs.length)));
  });
});

describe('landing play controller', () => {
  const labels = { pause: 'Pause', resume: 'Continue', replay: 'Replay' };

  it('renders like the server: finished, the button invisible but holding its place', () => {
    const html = renderToStaticMarkup(
      createElement(Play, { labels, aside: 'legend', children: createElement('svg') }),
    );
    expect(html).not.toContain('data-state');
    expect(html).toMatch(/<button[^>]*class="[^"]*\binvisible\b/);
    expect(html).toContain('legend');
    // Paper gets the finished plan and no button.
    expect(html).toMatch(/<button[^>]*class="[^"]*\bprint:hidden\b/);
  });

  it('keeps the visible key away from screen readers, which get the full description', () => {
    const html = renderToStaticMarkup(createElement(HallLegend, { taken: 'Taken', free: 'Free' }));
    expect(html).toMatch(/^<p aria-hidden="true"/);
  });

  it('has no button without labels', () => {
    const html = renderToStaticMarkup(createElement(Play, { children: createElement('svg') }));
    expect(html).not.toContain('<button');
  });
});

describe('play reducer', () => {
  const at = (patch: Partial<PlayState>): PlayState => ({ ...INITIAL, ...patch });

  it('arms only below the screen; on screen or above it shows the finished plan', () => {
    const phases = (['below', 'inView', 'above'] as const).map(
      (position) => playReducer(INITIAL, { type: 'hydrated', position, reduced: false }).phase,
    );
    expect(phases).toEqual(['ready', 'done', 'done']);
  });

  it('stays still under reduced motion and ignores a second hydration', () => {
    expect(playReducer(INITIAL, { type: 'hydrated', position: 'below', reduced: true }).phase).toBe(
      'still',
    );
    const ready = at({ phase: 'ready' });
    expect(playReducer(ready, { type: 'hydrated', position: 'inView', reduced: false })).toBe(
      ready,
    );
  });

  it('starts on entering and pauses off screen', () => {
    const playing = playReducer(at({ phase: 'ready' }), { type: 'entered' });
    expect(playing).toMatchObject({ phase: 'play', visible: true });
    expect(stageAttributes(playing)).toEqual({ 'data-state': 'run' });
    const away = playReducer(playing, { type: 'left' });
    expect(away).toMatchObject({ phase: 'play', visible: false });
    expect(stageAttributes(away)).toEqual({ 'data-state': 'run', 'data-paused': '' });
    expect(playReducer(at({ phase: 'done' }), { type: 'entered' }).phase).toBe('done');
  });

  it('keeps the first frame while armed', () => {
    expect(stageAttributes(at({ phase: 'ready' }))).toEqual({
      'data-state': 'run',
      'data-paused': '',
    });
    for (const phase of ['idle', 'done', 'still'] as const) {
      expect(stageAttributes(at({ phase }))).toEqual({});
    }
  });

  it('toggles pause and continue, also before it starts', () => {
    const playing = at({ phase: 'play', visible: true });
    const held = playReducer(playing, { type: 'toggle' });
    expect(held.held).toBe(true);
    expect(buttonLabel(held)).toBe('resume');
    expect(stageAttributes(held)).toHaveProperty('data-paused');
    expect(playReducer(held, { type: 'toggle' }).held).toBe(false);
    expect(playReducer(at({ phase: 'ready' }), { type: 'toggle' }).held).toBe(true);
    const enteredHeld = playReducer(at({ phase: 'ready', held: true }), { type: 'entered' });
    expect(stageAttributes(enteredHeld)).toHaveProperty('data-paused');
    expect(playReducer(at({ phase: 'still' }), { type: 'toggle' }).phase).toBe('still');
    expect(playReducer(INITIAL, { type: 'toggle' })).toEqual(INITIAL);
  });

  it('finishes on the end of the clock, and a cancel counts too', () => {
    expect(playReducer(at({ phase: 'play', held: true }), { type: 'ended' })).toMatchObject({
      phase: 'done',
      held: false,
    });
    expect(playReducer(at({ phase: 'ready' }), { type: 'ended' }).phase).toBe('done');
    expect(playReducer(at({ phase: 'still' }), { type: 'ended' }).phase).toBe('still');
    expect(playReducer(INITIAL, { type: 'ended' }).phase).toBe('idle');
  });

  it('replays from the first frame, in view or once back in view', () => {
    const inView = playReducer(at({ phase: 'done', visible: true, run: 2 }), { type: 'replay' });
    expect(inView).toMatchObject({ phase: 'play', run: 3, held: false });
    const away = playReducer(at({ phase: 'done', visible: false }), { type: 'replay' });
    expect(away).toMatchObject({ phase: 'ready', run: 1 });
    const viaButton = playReducer(at({ phase: 'done', visible: true }), { type: 'toggle' });
    expect(viaButton).toMatchObject({ phase: 'play', run: 1 });
    expect(playReducer(at({ phase: 'play', held: true }), { type: 'replay' }).held).toBe(false);
    expect(playReducer(at({ phase: 'still' }), { type: 'replay' }).phase).toBe('still');
    expect(playReducer(INITIAL, { type: 'replay' })).toEqual(INITIAL);
  });

  it('jumps to the finished plan when reduced motion is switched on, and back to replay', () => {
    const still = playReducer(at({ phase: 'play', held: true }), {
      type: 'motionChanged',
      reduced: true,
    });
    expect(still).toMatchObject({ phase: 'still', held: false });
    expect(buttonLabel(still)).toBeNull();
    expect(playReducer(still, { type: 'motionChanged', reduced: false }).phase).toBe('done');
    const ready = at({ phase: 'ready' });
    expect(playReducer(ready, { type: 'motionChanged', reduced: false })).toBe(ready);
  });

  it('labels the one button by phase and hides it until the script runs', () => {
    expect(buttonLabel(INITIAL)).toBeNull();
    expect(buttonLabel(at({ phase: 'ready' }))).toBe('pause');
    expect(buttonLabel(at({ phase: 'play' }))).toBe('pause');
    expect(buttonLabel(at({ phase: 'done' }))).toBe('replay');
  });
});
