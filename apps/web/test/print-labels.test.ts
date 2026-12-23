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

const place = (seats: ReturnType<typeof demo>) =>
  placePlanLabels(elements, seats, { hall: HALL, ...planLabelSizes(100) });

const pairs = (labels: PlanLabel[]) =>
  labels.flatMap((a, i) => labels.slice(i + 1).map((b) => [a, b] as const));

const LONG = (name: PersonName, i: number): PersonName =>
  i % 9 === 0 ? { firstName: 'Олександра-Вікторія', lastName: 'Христофорова-Задніпрянська' } : name;

describe.each([
  ['the demo hall', demo(1)],
  ['another guest list', demo(7)],
  ['very long names', demo(3, LONG)],
])('names on the plan: %s', (_case, seats) => {
  const { labels, numbered } = place(seats);

  it('never puts one name over another', () => {
    const boxes = new Map(labels.map((l) => [l, planLabelOutline(l)]));
    const clashes = pairs(labels).filter(([a, b]) => polygonsOverlap(boxes.get(a)!, boxes.get(b)!));
    expect(clashes).toEqual([]);
  });

  it('keeps names off chairs, the stage and the walls', () => {
    const stage = elements.find((e) => e.type === 'stage')!;
    const left = stage.x - stage.w / 2;
    const top = stage.y - stage.h / 2;
    const outline = [
      { x: left, y: top },
      { x: left + stage.w, y: top },
      { x: left + stage.w, y: top + stage.h },
      { x: left, y: top + stage.h },
    ];
    const chairs = elements.flatMap((e) => seatsOf(e));
    for (const label of labels) {
      const box = planLabelOutline(label);
      expect(polygonsOverlap(box, outline), label.text).toBe(false);
      expect(chairs.some((c) => circleOverlapsPolygon(c, CHAIR_SIZE_CM / 2 - 1, box))).toBe(false);
      for (const corner of box) {
        expect(corner.x >= 0 && corner.x <= HALL.widthCm).toBe(true);
        expect(corner.y >= 0 && corner.y <= HALL.heightCm).toBe(true);
      }
    }
  });

  it('writes a whole table one way or numbers it', () => {
    for (const [elementId, people] of seats) {
      const own = labels.filter((l) => l.elementId === elementId);
      if (numbered.has(elementId)) {
        expect(own).toEqual([]);
        continue;
      }
      expect(own).toHaveLength(people.size);
      expect(new Set(own.map((l) => l.fontSize)).size).toBe(1);
      const full = own.map((l) => {
        const { firstName, lastName = '' } = people.get(l.seatIndex)!;
        return l.text === `${firstName} ${lastName}`.trim();
      });
      const short = own.every((l) => / \S\.$/u.test(l.text) || !people.get(l.seatIndex)!.lastName);
      expect(full.every(Boolean) || short).toBe(true);
    }
  });
});

describe('plan document', () => {
  const context = {
    locale: 'uk' as const,
    strings: printStrings('uk'),
    theme: {} as never,
    couple: ['Олена', 'Тарас'] as [string, string],
    watermark: null,
  };
  const data = { ...HALL, elements, seats: demo(1) };

  it('lists every numbered seat beside the plan', () => {
    const { html } = planDocument(data, { paper: 'a3', names: true, subtitle: 'Банкет' }, context);
    const sheet = html.slice(0, html.indexOf('<section class="flow"'));
    expect(sheet).toContain('class="abs plan-legend"');
    const written = sheet.match(/class="plan-name"/g)?.length ?? 0;
    const listed = sheet.match(/<li>/g)?.length ?? 0;
    expect(written + listed).toBe(120);
    expect(sheet.match(/class="plan-seat"/g)).toHaveLength(listed);
  });

  it('draws neither names nor numbers when names are not wanted', () => {
    const { html } = planDocument(data, { paper: 'a3', names: false, subtitle: 'Банкет' }, context);
    expect(html).not.toMatch(/plan-name|plan-seat|plan-legend"/);
  });
});

describe('time zone caption', () => {
  it('names the city, in the language of the reader', () => {
    expect(zoneCity('Europe/Kyiv', 'uk')).toBe('Київ');
    expect(zoneCity('Europe/Warsaw', 'en')).toBe('Warsaw');
    expect(zoneCity('America/Argentina/Buenos_Aires', 'pl')).toBe('Buenos Aires');
  });
});
