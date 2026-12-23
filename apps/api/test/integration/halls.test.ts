import type { FloorPayloadDto, VersionDto } from '@wp/core/contracts/floor';
import type { ApplyHallDto, HallDto, HallSummaryDto } from '@wp/core/contracts/halls';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ok } from './fixtures.js';
import { errorCode, startTestApp, type TestApp } from './harness.js';
import { lapse, studio, studioWedding, subscribe, type Studio } from './studio-fixtures.js';

let t: TestApp;
beforeAll(async () => {
  t = await startTestApp();
});
afterAll(() => t.close());

const table = { type: 'round', x: 300, y: 300, w: 150, h: 150, seatCount: 8 };

const createHall = (s: Studio, body: object = {}) =>
  s.client.post<HallDto>(`${s.base}/halls`, { name: 'Зала', elements: [table], ...body });

/** A studio wedding whose banquet has a plan with one table and one seated guest. */
async function seatedWedding(s: Studio) {
  const weddingId = await studioWedding(s, {
    events: [{ kind: 'banquet', startTime: '16:00' }],
  });
  const { id: eventId } = await t.db.event.findFirstOrThrow({ where: { weddingId } });
  const base = `/weddings/${weddingId}/events/${eventId}`;
  await ok(s.client.request('PUT', `${base}/floor`, {}));
  const { element } = await ok(
    s.client.post<{ element: { id: string } }>(`${base}/floor/elements`, {
      type: 'rect',
      x: 500,
      y: 500,
      tableLabel: '7',
    }),
    201,
  );
  const household = await ok(
    s.client.post<{ guests: { id: string }[] }>(`/weddings/${weddingId}/households`, {
      name: 'H',
      guests: [{ firstName: 'Ганна' }],
    }),
    201,
  );
  const guestId = household.guests[0]!.id;
  await ok(
    s.client.post(`${base}/seating/batch`, {
      ops: [{ guestId, expect: null, to: { elementId: element.id, seatIndex: 0 } }],
    }),
  );
  return { weddingId, eventId, base, guestId };
}

describe('hall templates', () => {
  it('can be created, listed, changed and deleted', async () => {
    const s = await studio(t, 'studio_pro');
    const hall = await ok(createHall(s), 201);
    expect(hall).toMatchObject({ tables: 1, seats: 8, widthCm: expect.any(Number) });
    const changed = await ok(
      s.client.patch<HallDto>(`${s.base}/halls/${hall.id}`, {
        name: 'Тераса',
        elements: [table, { ...table, x: 700 }],
      }),
    );
    expect(changed).toMatchObject({ name: 'Тераса', tables: 2 });
    const { halls } = await ok(s.client.get<{ halls: HallSummaryDto[] }>(`${s.base}/halls`));
    expect(halls.map((h) => h.name)).toEqual(['Тераса']);
    expect((await s.client.request('DELETE', `${s.base}/halls/${hall.id}`)).status).toBe(204);
    expect((await s.client.get(`${s.base}/halls/${hall.id}`)).status).toBe(404);
  });

  it('keeps the element rules of a floor plan', async () => {
    const s = await studio(t);
    for (const element of [
      { ...table, type: 'throne' },
      { ...table, seatCount: 500 },
      { ...table, x: 'a' },
    ]) {
      expect(errorCode(await createHall(s, { elements: [element] }))).toBe('validation_failed');
    }
  });

  it('belong to Pro and Brand', async () => {
    const s = await studio(t, 'studio_start');
    expect(errorCode(await createHall(s))).toBe('feature_unavailable');
    await subscribe(t, s.studioId, 'studio_pro');
    const hall = await ok(createHall(s), 201);
    await subscribe(t, s.studioId, 'studio_start');
    const patched = await s.client.patch(`${s.base}/halls/${hall.id}`, { name: 'X' });
    expect(errorCode(patched)).toBe('feature_unavailable');
    // Old templates can still be cleared out.
    expect((await s.client.request('DELETE', `${s.base}/halls/${hall.id}`)).status).toBe(204);
    await lapse(t, s.studioId);
    expect(errorCode(await createHall(s))).toBe('read_only');
  });

  it('are private to their studio', async () => {
    const s = await studio(t);
    const other = await studio(t);
    const hall = await ok(createHall(s), 201);
    const target = await seatedWedding(other);
    expect((await other.client.get(`${other.base}/halls/${hall.id}`)).status).toBe(404);
    const applied = await other.client.post(`${other.base}/halls/${hall.id}/apply?confirm=true`, {
      weddingId: target.weddingId,
      eventId: target.eventId,
    });
    expect(applied.status).toBe(404);
    // Nor can a plan of another studio's wedding be copied or overwritten.
    const copied = await s.client.post(`${s.base}/halls/from-plan`, {
      name: 'Stolen',
      weddingId: target.weddingId,
      eventId: target.eventId,
    });
    expect(copied.status).toBe(404);
    const pushed = await s.client.post(`${s.base}/halls/${hall.id}/apply?confirm=true`, {
      weddingId: target.weddingId,
      eventId: target.eventId,
    });
    expect(pushed.status).toBe(404);
  });

  it('are taken from a plan and put onto another, keeping displaced guests', async () => {
    const s = await studio(t);
    const source = await seatedWedding(s);
    const hall = await ok(
      s.client.post<HallDto>(`${s.base}/halls/from-plan`, {
        name: 'З весілля',
        weddingId: source.weddingId,
        eventId: source.eventId,
      }),
      201,
    );
    expect(hall.elements).toMatchObject([{ type: 'rect', tableLabel: '7' }]);
    expect(JSON.stringify(hall)).not.toContain(source.guestId);

    const target = await seatedWedding(s);
    const path = `${s.base}/halls/${hall.id}/apply`;
    const body = { weddingId: target.weddingId, eventId: target.eventId };
    const asked = await s.client.post(path, body);
    expect([asked.status, errorCode(asked)]).toEqual([409, 'confirmation_required']);
    const before = await ok(s.client.get<FloorPayloadDto>(`${target.base}/floor`));
    expect(before.assignments.filter((a) => a.seat)).toHaveLength(1);

    const done = await ok(s.client.post<ApplyHallDto>(`${path}?confirm=true`, body));
    expect(done.displaced).toBe(1);
    // The seating being replaced can be looked up and brought back.
    const { versions } = await ok(
      s.client.get<{ versions: VersionDto[] }>(`${target.base}/floor/versions`),
    );
    expect(versions.map((v) => v.reason)).toContain('before_template');
    const after = await ok(s.client.get<FloorPayloadDto>(`${target.base}/floor`));
    expect(after.elements).toMatchObject([{ type: 'rect', tableLabel: '7' }]);
    expect(after.elements[0]!.id).not.toBe(before.elements[0]!.id);
    expect(after.assignments).toMatchObject([
      { guestId: target.guestId, seat: null, displacedFrom: { label: '7' } },
    ]);
  });

  it('go onto an event without a plan with no questions', async () => {
    const s = await studio(t);
    const hall = await ok(createHall(s), 201);
    const weddingId = await studioWedding(s, {
      events: [{ kind: 'banquet', startTime: '16:00' }],
    });
    const { id: eventId } = await t.db.event.findFirstOrThrow({ where: { weddingId } });
    const done = await ok(
      s.client.post<ApplyHallDto>(`${s.base}/halls/${hall.id}/apply`, { weddingId, eventId }),
    );
    expect(done.displaced).toBe(0);
    expect(await t.db.floorElement.count({ where: { planId: done.planId } })).toBe(1);
  });
});
