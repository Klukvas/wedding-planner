import { getBrand } from '@wp/config/brand';
import { LIMITS } from '@wp/config/limits';
import { LOCALES, type Locale } from '@wp/config/locales';
import { PLAN_SEED } from '@wp/config/plans';
import type { PricingDto } from '@wp/core/contracts/billing';
import { CORE_TEMPLATES, TEMPLATE_KEYS } from '@wp/core/contracts/site';
import { createTranslator } from 'next-intl';
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { oliveBranch } from '../src/components/botanical/olive.js';
import { Abilities } from '../src/components/landing/abilities.js';
import { Guests, Hall, Invitations } from '../src/components/landing/home.js';
import {
  atEnd,
  currentIndex,
  dragMark,
  lastReachable,
  nearestIndex,
  stepIndex,
  targetLeft,
  type Timers,
} from '../src/components/landing/slider-state.js';
import { soldPlans } from '../src/components/landing/sold.js';
import enCommon from '../../../messages/en/common.json';
import enInvitation from '../../../messages/en/invitation.json';
import en from '../../../messages/en/landing.json';
import plCommon from '../../../messages/pl/common.json';
import plInvitation from '../../../messages/pl/invitation.json';
import pl from '../../../messages/pl/landing.json';
import ukCommon from '../../../messages/uk/common.json';
import ukInvitation from '../../../messages/uk/invitation.json';
import uk from '../../../messages/uk/landing.json';

const messages = { uk, pl, en };
const invitation = { uk: ukInvitation, pl: plInvitation, en: enInvitation };
const common = { uk: ukCommon, pl: plCommon, en: enCommon };

let reply: PricingDto | null = null;
const pricing = (salesEnabled = true): PricingDto => ({
  salesEnabled,
  currency: 'USD',
  currencies: ['USD'],
  annualBilling: false,
  plans: PLAN_SEED.map(({ key, audience, limits, features, prices }) => ({
    key,
    audience,
    limits,
    features: { ...features },
    prices: prices.filter((p) => p.interval !== 'year'),
  })),
});

// The app's path alias is not set up for the test runner.
vi.mock('@/components/ui/cx', () => import('../src/components/ui/cx.js'));
vi.mock('@/components/ui/button', () => import('../src/components/ui/button.js'));
vi.mock('@/components/ui/badge', () => import('../src/components/ui/badge.js'));
vi.mock('@/components/botanical/olive-branch', () => ({ OliveBranch: () => null }));
vi.mock('@/lib/server/sales', () => ({ sales: async () => soldPlans(reply) }));
vi.mock('../src/components/landing/sample-card.js', () => ({ SampleCard: () => null }));
vi.mock('../src/components/landing/shots.js', () => {
  const shot = {
    avif: { src: '/a.avif', width: 4, height: 8 },
    webp: { src: '/a.webp', width: 4, height: 8 },
  };
  const cards = new Proxy({}, { get: () => shot });
  const set = { rsvp: shot, guests: shot, guestsPhone: shot, cards };
  return { SHOTS: { uk: set, pl: set, en: set } };
});
vi.mock('next-intl/server', () => ({
  getTranslations: ({ locale, namespace }: { locale: Locale; namespace: string }) =>
    createTranslator({
      locale,
      messages: {
        landing: messages[locale],
        common: common[locale],
        invitation: invitation[locale],
      } as never,
      namespace: namespace as never,
    }),
}));

const text = (html: string) =>
  html
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ');

const abilities = async (locale: Locale) => renderToStaticMarkup(await Abilities({ locale }));

afterEach(() => {
  vi.unstubAllEnvs();
  reply = null;
});

describe('slider arithmetic', () => {
  // Cards 248 px apart; the list scrolls 1000 px, so from card 5 on the row is at its end.
  const lefts = [0, 248, 496, 744, 992, 1240, 1488, 1736];
  const max = 1000;

  it('finds the card nearest to a scroll position', () => {
    expect(nearestIndex(lefts, 0)).toBe(0);
    expect(nearestIndex(lefts, 130)).toBe(1);
    expect(nearestIndex(lefts, 1000)).toBe(4);
  });

  it('never aims past the end of the list', () => {
    expect(targetLeft(lefts, 6, max)).toBe(max);
    expect(targetLeft(lefts, -3, max)).toBe(0);
    expect(targetLeft([], 2, max)).toBe(0);
  });

  it('counts a position one pixel short of the end as the end', () => {
    expect(atEnd(999.4, max)).toBe(true);
    expect(atEnd(998, max)).toBe(false);
  });

  it('steps from the card aimed at and stops where the list stops', () => {
    expect(lastReachable(lefts, max)).toBe(5);
    expect(stepIndex(1, 'next', lefts, max)).toBe(2);
    expect(stepIndex(5, 'ArrowRight', lefts, max)).toBe(5);
    expect(stepIndex(0, 'prev', lefts, max)).toBe(0);
    // From the end, one press back moves at once instead of using up an invisible step.
    expect(stepIndex(7, 'ArrowLeft', lefts, max)).toBe(4);
    expect(stepIndex(2, 'Home', lefts, max)).toBe(0);
    expect(stepIndex(0, 'End', lefts, max)).toBe(5);
  });

  it('brings back the card before the first one fully in view when Previous is pressed at the end', () => {
    // The end lies 108 px into card 4 and nearer to it than to card 5, the first fully in view.
    const end = 1100;
    expect(nearestIndex(lefts, end)).toBe(4);
    const from = currentIndex(lefts, end, end);
    expect(from).toBe(5);
    const back = stepIndex(from, 'prev', lefts, end);
    expect(back).toBe(4);
    expect(end - targetLeft(lefts, back, end)).toBeLessThan(lefts[1]!);
    // Away from the end the nearest card still counts.
    expect(currentIndex(lefts, 500, end)).toBe(2);
  });
});

describe('slider drag mark', () => {
  const SETTLE = 500;
  const setup = () => {
    let clock = 0;
    let queue: { at: number; run: () => void; id: number }[] = [];
    let next = 0;
    const timers: Timers = {
      set: (run, ms) => {
        next += 1;
        queue.push({ at: clock + ms, run, id: next });
        return next;
      },
      clear: (id) => {
        queue = queue.filter((t) => t.id !== id);
      },
    };
    const wait = (ms: number) => {
      clock += ms;
      const due = queue.filter((t) => t.at <= clock);
      queue = queue.filter((t) => t.at > clock);
      for (const t of due) t.run();
    };
    const marks: boolean[] = [];
    const mark = dragMark((on) => marks.push(on), SETTLE, timers);
    const on = () => marks.at(-1) === true;
    return { mark, wait, on };
  };

  it('drops the mark after a still press that follows a drag within the settle time', () => {
    const { mark, wait, on } = setup();
    mark.press();
    mark.drag();
    expect(on()).toBe(true);
    expect(mark.release()).toBe(true);
    wait(200);
    // A second press that does not move: no drag, and the mark still goes.
    mark.press();
    expect(mark.release()).toBe(false);
    wait(SETTLE);
    expect(on()).toBe(false);
  });

  it('keeps the mark through a second drag and drops it after that one', () => {
    const { mark, wait, on } = setup();
    mark.press();
    mark.drag();
    mark.release();
    wait(200);
    mark.press();
    mark.drag();
    wait(SETTLE);
    expect(on()).toBe(true);
    mark.release();
    wait(SETTLE);
    expect(on()).toBe(false);
  });

  it('drops the mark on a cancelled press and at once when the row goes away', () => {
    const cancelled = setup();
    cancelled.mark.press();
    cancelled.mark.drag();
    cancelled.mark.release();
    cancelled.wait(SETTLE);
    expect(cancelled.on()).toBe(false);
    const gone = setup();
    gone.mark.press();
    gone.mark.drag();
    gone.mark.dispose();
    expect(gone.on()).toBe(false);
    gone.wait(SETTLE);
    expect(gone.on()).toBe(false);
  });
});

describe.each(LOCALES)('home page abilities (%s)', (locale) => {
  const words = messages[locale];
  const items = words.can.items;

  it('names every ability with every placeholder filled in', async () => {
    reply = pricing();
    const html = await abilities(locale);
    for (const item of Object.values(items)) expect(text(html)).toContain(item.term);
    expect(html).not.toMatch(/[{}]/);
    expect(html).toContain('id="couples"');
    expect(html).toContain('href="/register"');
    expect(html).toContain(`href="/${locale}/studios"`);
  });

  it('offers the free start with the couple’s parts and only the planners’ page to planners', async () => {
    reply = pricing();
    const html = await abilities(locale);
    const planners = html.indexOf(`>${words.can.groups.planners}<`);
    expect(planners).toBeGreaterThan(0);
    expect(html.indexOf(`>${words.can.groups.day}<`)).toBeLessThan(html.indexOf('/register"'));
    expect(html.indexOf('href="/register"')).toBeLessThan(planners);
    expect(html.indexOf(`href="/${locale}/studios"`)).toBeGreaterThan(planners);
    expect(html.match(/href="\/register"/g)).toHaveLength(1);
  });

  it('keeps every number with its unit on one line', async () => {
    reply = pricing();
    const html = await abilities(locale);
    const sentences = [...html.matchAll(/<dd[^>]*>([^<]*)<\/dd>/g)].map((m) => m[1]!);
    expect(sentences.length).toBeGreaterThan(5);
    for (const sentence of sentences) expect(sentence).not.toMatch(/\d [\p{L}]/u);
    const finder = sentences.find((s) => s.startsWith(items.finder.text.slice(0, 12)))!;
    expect(finder).toContain(`${LIMITS.finderDaysAfter}\u00a0`);
    expect(finder).not.toMatch(/\b1\u00a0/);
  });

  it('marks only what the free plan lacks, as buyable while sales are on', async () => {
    reply = pricing();
    const html = text(await abilities(locale));
    const marked = (key: keyof typeof items) =>
      html.includes(`${items[key].term} ${words.can.full}`);
    for (const key of ['budget', 'timeline', 'roles', 'print'] as const) {
      expect(marked(key)).toBe(true);
    }
    for (const key of ['invitations', 'guests', 'hall', 'finder', 'studio'] as const) {
      expect(marked(key)).toBe(false);
    }
    expect(html).not.toContain(words.can.unavailable);
    expect(html).toContain(items.studio.text);
  });

  it('says the full plan cannot be bought while sales are off', async () => {
    reply = pricing(false);
    const html = text(await abilities(locale));
    expect(html).toContain(words.can.unavailable);
    expect(html).toContain(words.studios.closed);
    expect(html).not.toContain(items.studio.text);
  });

  it('does not promise studio plans while prices cannot be read', async () => {
    reply = null;
    const html = text(await abilities(locale));
    expect(html).toContain(words.studios.unknown);
  });

  it('leaves out what a switched-off feature would offer', async () => {
    reply = pricing();
    vi.stubEnv('FEATURE_BUDGET', 'false');
    vi.stubEnv('FEATURE_TIMELINE', 'false');
    const html = text(await abilities(locale));
    for (const key of ['budget', 'timeline', 'roles'] as const) {
      expect(html).not.toContain(items[key].term);
    }
    expect(html).toContain(items.print.term);
  });

  it('marks the seating rules of the hall with the same words', async () => {
    reply = pricing(false);
    const html = text(renderToStaticMarkup(await Hall({ locale })));
    expect(html).toContain(`${words.hall.points.rules.term} ${words.can.unavailable}`);
  });

  it('shows four invitation designs when only the core ones are on', async () => {
    const count = async () => {
      const html = renderToStaticMarkup(await Invitations({ locale }));
      return html.match(/<li>/g)?.length;
    };
    expect(await count()).toBe(TEMPLATE_KEYS.length);
    vi.stubEnv('FEATURE_ALL_TEMPLATES', 'false');
    expect(await count()).toBe(CORE_TEMPLATES.length);
  });

  it('renders the slider buttons invisible until the script measures the row', async () => {
    const html = renderToStaticMarkup(await Invitations({ locale }));
    expect(html).toContain('id="invitation-cards"');
    expect(html.match(/aria-controls="invitation-cards"/g)).toHaveLength(2);
    expect(html).toMatch(/class="[^"]*\binvisible\b[^"]*"><button/);
    expect(html).not.toMatch(/\sdisabled=""/);
    expect(html).toContain(`aria-label="${words.templates.next}"`);
  });

  it('renders the guest reply as it ends: the answer, with the wait hidden', async () => {
    const html = renderToStaticMarkup(await Guests({ locale }));
    expect(html).not.toContain('data-state');
    expect(html).toContain('data-clock=""');
    expect(text(html)).toContain(words.guests.reply.family);
    const waiting = common[locale].response.waiting;
    expect(html).toMatch(new RegExp(`aria-hidden="true"><span[^>]*>.*?${waiting}`));
    expect(html).toContain(common[locale].response.yes);
  });
});

describe('hero branch drawing', () => {
  const sheet = readFileSync(
    new URL('../src/components/landing/landing.module.css', import.meta.url),
    'utf8',
  );
  // The olive card's top branch (templates/olive/card.tsx).
  const strokes =
    oliveBranch({ width: 520, height: 150, seed: 7, leaves: 17, fruits: 5 }).match(
      /<path [^>]*\/>|<g [^>]*>.*?<\/g>/g,
    ) ?? [];
  // A leaf starts with its straight petiole, an olive with its curved unclassed stalk.
  const starts = (pattern: RegExp) =>
    strokes.flatMap((stroke, i) => (pattern.test(stroke) ? [i + 1] : []));
  const leaves = starts(/^<path d="M[\d. -]+L[\d. -]+"\/>$/);
  const olives = starts(/^<path d="M[^"]*Q[^"]*"\/>$/).filter((i) => strokes[i]?.startsWith('<g'));

  it('starts every band of the pen on a leaf, after the two strokes of the stem', () => {
    expect(leaves[0]).toBe(3);
    expect(leaves).toHaveLength(18);
    const bands = [...sheet.matchAll(/:nth-child\(n \+ (\d+)\)/g)].map((m) => Number(m[1]));
    expect(bands.length).toBeGreaterThan(4);
    expect(bands.at(-1)).toBe(olives[0]);
    for (const band of bands.slice(0, -1)) expect(leaves).toContain(band);
  });

  it('draws only the branch, and leaves it finished for reduced motion and print', () => {
    expect(sheet).toMatch(/@keyframes pen \{\s*from \{[^}]*stroke-dashoffset/);
    expect(sheet).toMatch(/var\(--pen, 0ms\) backwards;/);
    expect(sheet).not.toMatch(/animation:[^;]*\bpen\b[^;]*\b(forwards|both)\b/);
    const pen = [...sheet.matchAll(/^\s*([^{}@]*)\{[^}]*animation: pen/gm)].map((m) => m[1]!);
    for (const selector of pen) expect(selector).toContain('.heroCard :global(.botanical)');
    expect(sheet).toMatch(/@media print \{[^@]*\.heroCard \*[^}]*animation: none !important/);
  });
});

describe('home page words', () => {
  it('no longer carry the removed sections and pictures', () => {
    for (const words of Object.values(messages)) {
      expect(words).not.toHaveProperty('paths');
      expect(words).not.toHaveProperty('day');
      expect(words.studios).toHaveProperty('alt');
    }
  });

  it.each(LOCALES)('in %s describe the hall drawing, no longer its screenshots', (locale) => {
    const { hall } = messages[locale] as { hall: Record<string, unknown> };
    for (const gone of ['alt', 'altPhone', 'caption']) expect(hall).not.toHaveProperty(gone);
    const { description, family } = messages[locale].hall.drawing;
    expect(description).toContain('16 × 11');
    expect(description).toContain(family.split(' ').at(-1)!.slice(0, 5));
  });

  it('do not name the product: it comes from the brand alone', () => {
    const name = getBrand().name.toLowerCase();
    for (const words of Object.values(messages)) {
      const added = JSON.stringify([words.can, words.guests, words.templates, words.hall]);
      expect(added.toLowerCase()).not.toContain(name);
    }
  });
});
