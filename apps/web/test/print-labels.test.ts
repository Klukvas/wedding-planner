import {
  circleOverlapsPolygon,
  CHAIR_SIZE_CM,
  polygonsOverlap,
  seatsOf,
  type PersonName,
} from '@wp/core/floor';
import {
  placePlanLabels,
  planLabelOutline,
  planLabelSizes,
  zoneCity,
  type PlanLabel,
} from '@wp/core/print';
import { describe, expect, it } from 'vitest';
import { planDocument } from '../../api/src/print/documents/plan.js';
import { printStrings } from '../../api/src/print/strings.js';
import { buildHouseholds } from '../../../scripts/synthetic/guests.js';
import { buildHall, HALL, seatGuests } from '../../../scripts/synthetic/hall.js';
import { createRandom } from '../../../scripts/synthetic/random.js';

const elements = buildHall('demo').map((e) => ({ ...e, rotation: 0, zIndex: 0 }));

/** The hall and the 120 seated guests of the demo wedding. */
function demo(seed: number, rename?: (name: PersonName, index: number) => PersonName) {
  const households = buildHouseholds(createRandom(seed), 'demo', 150);
  const guests = new Map(households.flatMap((h) => h.guests).map((g) => [g.id, g]));
  const seats = new Map<string, Map<number, PersonName>>();
  seatGuests(households, elements, 120).forEach(({ guestId, elementId, seatIndex }, i) => {
    const { firstName, lastName } = guests.get(guestId)!;
    let table = seats.get(elementId);
    if (!table) seats.set(elementId, (table = new Map()));
    table.set(seatIndex, rename?.({ firstName, lastName }, i) ?? { firstName, lastName });
  });
  return seats;
}

const pairs = (labels: PlanLabel[]) =>
  labels.flatMap((a, i) => labels.slice(i + 1).map((b) => [a, b] as const));

const LONG = (name: PersonName, i: number): PersonName =>
  i % 9 === 0 ? { firstName: 'Олександра-Вікторія', lastName: 'Христофорова-Задніпрянська' } : name;

/** Four small tables far apart, where every name has room. */
const sparse = [0, 1, 2, 3].map((i) => ({
  ...elements.find((e) => e.type === 'round')!,
  id: `sparse-${i}`,
  x: 700 + (i % 2) * 1500,
  y: 600 + Math.floor(i / 2) * 1100,
  seatCount: 4,
  tableLabel: String(i + 1),
}));
const fourEach = new Map(
  sparse.map((e) => [
    e.id,
    new Map([0, 1, 2, 3].map((i) => [i, { firstName: 'Оля', lastName: 'Мороз' }])),
  ]),
);

const PT_MM = 25.4 / 72;
const paperPt = (planCm: number, scale: 50 | 100 | 200) => (planCm * 10) / scale / PT_MM;

describe.each([
  ['the demo hall', elements, demo(1)],
  ['another guest list', elements, demo(7)],
  ['very long names', elements, demo(3, LONG)],
  ['a sparse hall', sparse, fourEach],
])('names on the plan: %s', (_case, hall, seats) => {
  const { mode, labels } = placePlanLabels(hall, seats, { hall: HALL, ...planLabelSizes(100) });

  it('has one way of writing for the whole plan', () => {
    if (mode === 'numbers') {
      expect(labels).toEqual([]);
      return;
    }
    const people = [...seats.values()].reduce((sum, table) => sum + table.size, 0);
    expect(labels).toHaveLength(people);
    expect(new Set(labels.map((l) => l.fontSize)).size).toBe(1);
    const full = labels.map((l) => {
      const { firstName, lastName = '' } = seats.get(l.elementId)!.get(l.seatIndex)!;
      return l.text === `${firstName} ${lastName}`.trim();
    });
    expect(full.every(Boolean) || full.every((f) => !f)).toBe(true);
  });

  it('writes no name below 6 pt', () => {
    for (const label of labels) expect(paperPt(label.fontSize, 100)).toBeGreaterThanOrEqual(5.99);
  });

  it('never puts one name over another, a chair, the stage or a wall', () => {
    const boxes = new Map(labels.map((l) => [l, planLabelOutline(l)]));
    const clashes = pairs(labels).filter(([a, b]) => polygonsOverlap(boxes.get(a)!, boxes.get(b)!));
    expect(clashes).toEqual([]);
    const stage = hall.find((e) => e.type === 'stage');
    const chairs = hall.flatMap((e) => seatsOf(e));
    for (const label of labels) {
      const box = boxes.get(label)!;
      if (stage) {
        const [l, t] = [stage.x - stage.w / 2, stage.y - stage.h / 2];
        const outline = [
          { x: l, y: t },
          { x: l + stage.w, y: t },
          { x: l + stage.w, y: t + stage.h },
          { x: l, y: t + stage.h },
        ];
        expect(polygonsOverlap(box, outline), label.text).toBe(false);
      }
      expect(chairs.some((c) => circleOverlapsPolygon(c, CHAIR_SIZE_CM / 2 - 1, box))).toBe(false);
      for (const corner of box) {
        expect(corner.x >= 0 && corner.x <= HALL.widthCm).toBe(true);
        expect(corner.y >= 0 && corner.y <= HALL.heightCm).toBe(true);
      }
    }
  });
});

it('keeps names where they all fit', () => {
  const sizes = planLabelSizes(100);
  expect(placePlanLabels(sparse, fourEach, { hall: HALL, ...sizes }).mode).toBe('names');
});

describe('plan document', () => {
  const context = {
    locale: 'uk' as const,
    strings: printStrings('uk'),
    theme: {} as never,
    couple: ['Олена', 'Тарас'] as [string, string],
    watermark: null,
  };
  const chairs = elements.reduce((sum, e) => sum + e.seatCount, 0);
  const tables = elements.filter((e) => e.seatCount > 0).length;
  const count = (html: string, pattern: RegExp) => html.match(pattern)?.length ?? 0;

  it.each([
    ['a3', 100],
    ['a4', 200],
  ] as const)('numbers every seat and lists every table on %s at 1:%i', (paper, scale) => {
    const data = { ...HALL, parts: [], elements, seats: demo(1) };
    const { html } = planDocument(data, { paper, names: true, subtitle: 'Банкет' }, context);
    expect(html).toContain(`data-scale="${scale}"`);
    expect(count(html, /class="plan-name"/g)).toBe(0);
    expect(count(html, /class="plan-seat[ "]/g)).toBe(chairs);
    // The legend is beside the plan or on its own sheets, and complete either way.
    expect(count(html, /<li><b/g)).toBe(120);
    expect(count(html, /<h3 class="display"/g)).toBe(tables);
    const size = Number(/<text [^>]*font-size="([\d.]+)"[^>]*class="plan-seat/.exec(html)![1]);
    expect(paperPt(size, scale)).toBeGreaterThanOrEqual(5.99);
  });

  it('writes every name on a plan that has room, without seat numbers', () => {
    const data = { ...HALL, parts: [], elements: sparse, seats: fourEach };
    const { html } = planDocument(data, { paper: 'a3', names: true, subtitle: 'Банкет' }, context);
    expect(count(html, /class="plan-name"/g)).toBe(16);
    expect(html).not.toContain('class="plan-seat');
  });

  it('draws neither names nor numbers when names are not wanted', () => {
    const data = { ...HALL, parts: [], elements, seats: demo(1) };
    const { html } = planDocument(data, { paper: 'a3', names: false, subtitle: 'Банкет' }, context);
    expect(html).not.toMatch(/class="plan-(name|seat)|plan-legend"/);
  });
});

describe('time zone caption', () => {
  it('names the city, in the language of the reader', () => {
    expect(zoneCity('Europe/Kyiv', 'uk')).toBe('Київ');
    expect(zoneCity('Europe/Warsaw', 'en')).toBe('Warsaw');
    expect(zoneCity('America/Argentina/Buenos_Aires', 'pl')).toBe('Buenos Aires');
  });
});
