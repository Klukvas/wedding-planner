import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startTestApp, type TestApp } from './harness.js';

let t: TestApp;
beforeAll(async () => {
  t = await startTestApp();
});
afterAll(() => t.close());

async function seatedWedding(id: string) {
  const day = new Date('2030-06-15');
  await t.db.wedding.create({
    data: {
      id,
      publicId: `${id}-p`,
      finderSlug: `${id}-f`,
      partner1Name: 'A',
      partner2Name: 'B',
      date: day,
      city: 'Lviv',
      timezone: 'Europe/Kyiv',
      currency: 'UAH',
      locales: ['uk'],
      defaultLocale: 'uk',
    },
  });
  const eventId = `${id}-event`;
  await t.db.event.create({
    data: { id: eventId, weddingId: id, kind: 'banquet', date: day, startTime: '16:00' },
  });
  await t.db.household.create({
    data: { id: `${id}-h`, publicId: `${id}-hp`, weddingId: id, name: 'H' },
  });
  await t.db.guest.create({
    data: { id: `${id}-g`, weddingId: id, householdId: `${id}-h`, firstName: 'G' },
  });
  const planId = `${id}-plan`;
  await t.db.floorPlan.create({
    data: { id: planId, weddingId: id, eventId, widthCm: 2000, heightCm: 1000 },
  });
  const table = await t.db.floorElement.create({
    data: {
      id: `${id}-table`,
      weddingId: id,
      planId,
      type: 'round',
      x: 100,
      y: 100,
      w: 180,
      h: 180,
      seatCount: 8,
    },
  });
  const seat = { weddingId: id, eventId, guestId: `${id}-g`, elementId: table.id, seatIndex: 0 };
  await t.db.seatAssignment.create({ data: seat });
  return { eventId, planId, table, seat };
}

describe('database rules', () => {
  it('never loses a seat by removing its table or plan', async () => {
    const { planId, table } = await seatedWedding('rules1');
    await expect(t.db.floorElement.delete({ where: { id: table.id } })).rejects.toThrow();
    await expect(t.db.floorPlan.delete({ where: { id: planId } })).rejects.toThrow();
  });

  it('removes everything with the event or the wedding', async () => {
    const first = await seatedWedding('rules2');
    await t.db.event.delete({ where: { id: first.eventId } });
    await seatedWedding('rules3');
    await t.db.wedding.delete({ where: { id: 'rules3' } });
    expect(
      await t.db.seatAssignment.count({ where: { weddingId: { in: ['rules2', 'rules3'] } } }),
    ).toBe(0);
  });

  it('rejects a second guest on one seat and half a seat', async () => {
    const { seat } = await seatedWedding('rules4');
    await t.db.guest.create({
      data: { id: 'rules4-g2', weddingId: 'rules4', householdId: 'rules4-h', firstName: 'X' },
    });
    const data = { ...seat, guestId: 'rules4-g2' };
    await expect(t.db.seatAssignment.create({ data })).rejects.toThrow();
    await expect(
      t.db.seatAssignment.create({ data: { ...data, seatIndex: null } }),
    ).rejects.toThrow();
  });
});
