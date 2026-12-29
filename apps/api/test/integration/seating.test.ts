import type { FloorChangesDto } from '@wp/core/contracts/floor';
import type {
  AutoseatProposalDto,
  ReleaseResultDto,
  RuleResultDto,
  SeatingResultDto,
  ViolationsDto,
} from '@wp/core/contracts/seating';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { releaseGuestSeats, seatedGuests } from '../../src/modules/seating/release.js';
import {
  addElement,
  addEvent,
  addGuests,
  assign,
  buyFull,
  createScene,
  ifMatch,
  payload,
  seatAt,
  seats,
  signUp,
  type Scene,
} from './floor-fixtures.js';
import { errorCode, startTestApp, type Client, type Reply, type TestApp } from './harness.js';

let t: TestApp;
beforeAll(async () => {
  t = await startTestApp();
});
afterAll(() => t.close());

const details = <T>(reply: Reply) => (reply.body as { error: { details: T } }).error.details;

const respond = (weddingId: string, eventId: string, guestId: string, status: 'declined') =>
  t.db.eventResponse.create({ data: { weddingId, eventId, guestId, status } });

/**
 * The couple, the other partner and two helpers. One person runs at most three writes at once
 * (common/write-admission), so a race of many parallel writes needs several of them.
 */
async function editors(scene: Scene): Promise<Client[]> {
  const people = [scene.client];
  for (const role of ['couple', 'helper', 'helper'] as const) {
    const other = await signUp(t);
    await t.db.weddingMember.create({
      data: {
        weddingId: scene.weddingId,
        userId: other.userId,
        role,
        sections: role === 'helper' ? ['seating'] : [],
      },
    });
    people.push(other.client);
  }
  return people;
}

/**
 * Twelve new tables at once from four people on the four plans of a new wedding. Writes of one
 * plan wait for each other on its row, so only the wedding lock keeps the plans of different
 * events from counting the tables at the same time.
 */
async function tablesAtOnce(): Promise<{ scene: Scene; replies: Reply[] }> {
  const scene = await createScene(t, { full: false });
  const plans = [scene.base];
  for (let i = 0; i < 3; i += 1) {
    const eventId = await addEvent(t, scene.weddingId);
    plans.push(`/weddings/${scene.weddingId}/events/${eventId}`);
    await scene.client.request('PUT', `${plans.at(-1)}/floor`, {});
  }
  const people = await editors(scene);
  const replies = await Promise.all(
    Array.from({ length: 12 }, (_, i) =>
      people[i % people.length]!.post(`${plans[i % plans.length]}/floor/elements`, {
        type: i % 3 ? 'round' : 'rect',
        x: 100 * i,
        y: 100,
      }),
    ),
  );
  return { scene, replies };
}

describe('seating batch', () => {
  it('assigns, swaps and unassigns, refusing stale or taken seats', async () => {
    const scene = await createScene(t, { households: [3] });
    const [a, b, c] = scene.households[0]!.guests as [string, string, string];
    const one = await addElement(scene, { seatCount: 4 });
    const two = await addElement(scene, { x: 900, seatCount: 4 });
    await assign(scene, [
      { guestId: a, to: seatAt(one, 0) },
      { guestId: b, to: seatAt(two, 1) },
    ]);

    const stale = await assign(scene, [{ guestId: a, to: seatAt(two, 3) }]);
    expect([stale.status, errorCode(stale)]).toEqual([409, 'stale_version']);
    expect(details<{ assignments: unknown[] }>(stale).assignments).toEqual([
      { guestId: a, seat: seatAt(one, 0), displacedFrom: null },
    ]);
    const taken = await assign(scene, [{ guestId: c, to: seatAt(one, 0) }]);
    expect([taken.status, errorCode(taken)]).toEqual([409, 'seat_taken']);
    const double = await assign(scene, [
      { guestId: c, to: seatAt(one, 2) },
      { guestId: a, expect: seatAt(one, 0), to: seatAt(one, 2) },
    ]);
    expect(double.status).toBe(400);
    const beyond = await assign(scene, [{ guestId: c, to: seatAt(one, 4) }]);
    expect([beyond.status, errorCode(beyond)]).toEqual([409, 'stale_version']);

    const swap = await assign(scene, [
      { guestId: a, expect: seatAt(one, 0), to: seatAt(two, 1) },
      { guestId: b, expect: seatAt(two, 1), to: seatAt(one, 0) },
    ]);
    expect(swap.status).toBe(200);
    expect(seats((await payload(scene)).assignments)).toEqual({
      [a]: `${two.id}:1`,
      [b]: `${one.id}:0`,
    });
    await assign(scene, [{ guestId: a, expect: seatAt(two, 1), to: null }]);
    expect(seats((await payload(scene)).assignments)).toEqual({ [b]: `${one.id}:0` });
    expect(await t.db.activityLog.count({ where: { action: 'seating.changed' } })).toBeGreaterThan(
      0,
    );
  });

  it('gives one chair to only one of two parallel requests', async () => {
    const scene = await createScene(t, { households: [2] });
    const table = await addElement(scene);
    const replies = await Promise.all(
      scene.households[0]!.guests.map((guestId) =>
        assign(scene, [{ guestId, to: seatAt(table, 0) }]),
      ),
    );
    expect(replies.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(errorCode(replies.find((r) => r.status === 409)!)).toBe('seat_taken');
  });

  it('seats only guests invited to the event', async () => {
    const scene = await createScene(t, { households: [1] });
    const table = await addElement(scene);
    const eventId = await addEvent(t, scene.weddingId);
    const elsewhere: Scene = { ...scene, eventId, households: [] };
    await addGuests(t, elsewhere, [1]);
    const outsider = elsewhere.households[0]!.guests[0]!;
    const reply = await assign(scene, [{ guestId: outsider, to: seatAt(table, 0) }]);
    expect([reply.status, errorCode(reply)]).toEqual([409, 'guest_not_invited']);
    const other = await createScene(t, { households: [1] });
    const foreign = await assign(scene, [
      { guestId: other.households[0]!.guests[0]!, to: seatAt(table, 0) },
    ]);
    expect(foreign.status).toBe(404);
    expect((await payload(scene)).guests.map((g) => g.id)).toEqual(scene.households[0]!.guests);
  });

  it('seats a guest on the first free chair and a family together', async () => {
    const scene = await createScene(t, { households: [1, 1, 3, 4] });
    const [solo, other, family, big] = scene.households;
    const table = await addElement(scene, { seatCount: 6 });
    const atTable = (body: object) =>
      scene.client.post<SeatingResultDto>(`${scene.base}/seating/at-table`, {
        elementId: table.id,
        ...body,
      });
    await assign(scene, [{ guestId: solo!.guests[0]!, to: seatAt(table, 1) }]);
    const first = await atTable({ guestId: other!.guests[0] });
    expect(first.body.assignments[0]!.seat).toEqual(seatAt(table, 0));

    await respond(scene.weddingId, scene.eventId, family!.guests[2]!, 'declined');
    const together = await atTable({ householdId: family!.id });
    expect(together.body.assignments.map((a) => a.seat!.seatIndex).sort()).toEqual([2, 3]);

    const full = await atTable({ householdId: big!.id });
    expect([full.status, errorCode(full)]).toEqual([409, 'not_enough_seats']);
    expect(details(full)).toEqual({ free: 2, needed: 4 });
    expect(Object.keys(seats((await payload(scene)).assignments))).toHaveLength(4);
  });

  it('moves people from a table only if they are where the caller saw them', async () => {
    const scene = await createScene(t, { households: [2] });
    const family = scene.households[0]!;
    const [a, b] = family.guests as [string, string];
    const one = await addElement(scene);
    const two = await addElement(scene, { x: 900 });
    await assign(scene, [{ guestId: a, to: seatAt(one, 0) }]);
    const atTable = (body: object) =>
      scene.client.post<SeatingResultDto>(`${scene.base}/seating/at-table`, {
        elementId: two.id,
        ...body,
      });

    const stale = await atTable({ guestId: a, expected: [{ guestId: a, seat: null }] });
    expect([stale.status, errorCode(stale)]).toEqual([409, 'stale_version']);
    expect(details<{ assignments: unknown[] }>(stale).assignments).toEqual([
      { guestId: a, seat: seatAt(one, 0), displacedFrom: null },
    ]);
    // A member the caller does not know about must not be moved either.
    const partly = await atTable({
      householdId: family.id,
      expected: [{ guestId: a, seat: seatAt(one, 0) }],
    });
    expect(errorCode(partly)).toBe('stale_version');
    expect(seats((await payload(scene)).assignments)).toEqual({ [a]: `${one.id}:0` });

    const fresh = await atTable({
      householdId: family.id,
      expected: [
        { guestId: a, seat: seatAt(one, 0) },
        { guestId: b, seat: null },
      ],
    });
    expect(fresh.status).toBe(200);
    expect(Object.values(seats((await payload(scene)).assignments)).sort()).toEqual([
      `${two.id}:0`,
      `${two.id}:1`,
    ]);
  });

  it('keeps a declined guest marked until the seats are released', async () => {
    const scene = await createScene(t, { households: [2] });
    const [a, b] = scene.households[0]!.guests as [string, string];
    const table = await addElement(scene);
    await assign(scene, [
      { guestId: a, to: seatAt(table, 0) },
      { guestId: b, to: seatAt(table, 1) },
    ]);
    const since = (await payload(scene)).plan.revision;
    await respond(scene.weddingId, scene.eventId, b, 'declined');
    const feed = (
      await scene.client.get<FloorChangesDto>(`${scene.base}/floor/changes?since=${since}`)
    ).body;
    // The answer does not move the plan, so the feed carries the current list.
    expect([feed.revision, feed.assignments, feed.declinedSeated]).toEqual([since, [], [b]]);
    expect((await payload(scene)).guests.find((g) => g.id === b)!.rsvp).toBe('declined');

    const released = await scene.client.post<ReleaseResultDto>(
      `${scene.base}/seating/release-declined`,
    );
    expect(released.body).toMatchObject({ released: 1, revision: since + 1 });
    expect(seats((await payload(scene)).assignments)).toEqual({ [a]: `${table.id}:0` });
    const again = await scene.client.post<ReleaseResultDto>(
      `${scene.base}/seating/release-declined`,
    );
    expect(again.body).toMatchObject({ released: 0, revision: since + 1 });
  });

  it('frees the seats of deleted guests, with or without the guest module', async () => {
    const scene = await createScene(t, { households: [2, 1] });
    const [a, b] = scene.households[0]!.guests as [string, string];
    const c = scene.households[1]!.guests[0]!;
    const table = await addElement(scene);
    await assign(
      scene,
      [a, b, c].map((guestId, i) => ({ guestId, to: seatAt(table, i) })),
    );
    let since = (await payload(scene)).plan.revision;
    const feed = async () => {
      const reply = await scene.client.get<FloorChangesDto>(
        `${scene.base}/floor/changes?since=${since}`,
      );
      since = reply.body.revision;
      return reply.body.assignments;
    };

    // The path of the guest module: confirm, then free in the deleting transaction.
    expect(await seatedGuests(t.db, scene.weddingId, [a])).toEqual([
      { guestId: a, eventId: scene.eventId },
    ]);
    await t.db.$transaction(async (tx) => {
      await tx.guest.update({ where: { id: a }, data: { deletedAt: new Date() } });
      await releaseGuestSeats(tx, scene.weddingId, [a]);
    });
    expect(await feed()).toEqual([{ guestId: a, seat: null, displacedFrom: null }]);

    // Anything else that removed or uninvited a guest is noticed by the next poll.
    await t.db.guest.update({ where: { id: b }, data: { deletedAt: new Date() } });
    expect(await feed()).toEqual([{ guestId: b, seat: null, displacedFrom: null }]);
    await t.db.householdEventInvite.deleteMany({
      where: { householdId: scene.households[1]!.id },
    });
    expect(await feed()).toEqual([{ guestId: c, seat: null, displacedFrom: null }]);
    expect((await payload(scene)).assignments).toEqual([]);
  });
});

describe('rules and autoseat', () => {
  it('manages rules and reports violations with their seats', async () => {
    const scene = await createScene(t, { households: [2, 2] });
    const [one, two] = scene.households;
    const table = await addElement(scene);
    const rules = `${scene.base}/seating/rules`;
    const single = await scene.client.post(rules, {
      type: 'apart',
      members: [{ householdId: one!.id }],
    });
    expect(single.status).toBe(400);
    const foreign = await scene.client.post(rules, {
      type: 'apart',
      members: [{ householdId: one!.id }, { guestId: 'nobody' }],
    });
    expect(foreign.status).toBe(404);

    const created = await scene.client.post<RuleResultDto>(rules, {
      type: 'apart',
      members: [{ householdId: one!.id }, { householdId: two!.id }],
    });
    expect(created.status).toBe(201);
    await assign(scene, [
      { guestId: one!.guests[0]!, to: seatAt(table, 0) },
      { guestId: two!.guests[0]!, to: seatAt(table, 1) },
    ]);
    const violations = async () =>
      (await scene.client.get<ViolationsDto>(`${scene.base}/seating/violations`)).body.violations;
    expect(await violations()).toMatchObject([
      {
        ruleId: created.body.rule.id,
        type: 'apart',
        seats: [seatAt(table, 0), seatAt(table, 1)],
      },
    ]);
    const path = `${rules}/${created.body.rule.id}`;
    const together = {
      type: 'together',
      members: [{ householdId: one!.id }, { householdId: two!.id }],
    };
    expect((await scene.client.patch(path, together)).status).toBe(400);
    expect((await scene.client.request('DELETE', path)).status).toBe(400);
    const { revision } = created.body.rule;
    const updated = await ifMatch<RuleResultDto>(scene.client, 'PATCH', path, revision, together);
    expect(updated.status).toBe(200);
    // A partner who still shows the old rule can neither overwrite nor remove it.
    for (const method of ['PATCH', 'DELETE']) {
      const body = method === 'PATCH' ? together : undefined;
      const stale = await ifMatch(scene.client, method, path, revision, body);
      expect([stale.status, errorCode(stale)]).toEqual([409, 'stale_version']);
      expect(details<{ rule: unknown }>(stale).rule).toEqual(updated.body.rule);
    }
    expect((await payload(scene)).rules).toEqual([updated.body.rule]);
    expect(await violations()).toEqual([]);
    const since = (await payload(scene)).plan.revision;
    const removed = await ifMatch(scene.client, 'DELETE', path, updated.body.rule.revision);
    expect(removed.status).toBe(200);
    const feed = await scene.client.get<FloorChangesDto>(
      `${scene.base}/floor/changes?since=${since}`,
    );
    expect(feed.body.rules).toMatchObject([{ id: created.body.rule.id, deleted: true }]);
    expect((await payload(scene)).rules).toEqual([]);
  });

  it('proposes without writing and applies only to the plan it saw', async () => {
    const scene = await createScene(t, { households: [4, 3, 2, 1] });
    const [a, b] = scene.households;
    const tables = [
      await addElement(scene, { seatCount: 6 }),
      await addElement(scene, { x: 900, seatCount: 6 }),
      await addElement(scene, { x: 1300, seatCount: 6, locked: true }),
    ];
    await scene.client.post(`${scene.base}/seating/rules`, {
      type: 'apart',
      members: [{ householdId: a!.id }, { householdId: b!.id }],
    });
    await assign(scene, [{ guestId: a!.guests[0]!, to: seatAt(tables[1]!, 5) }]);
    const propose = async () =>
      (await scene.client.post<AutoseatProposalDto>(`${scene.base}/seating/autoseat`, {})).body;
    const proposal = await propose();
    expect(proposal.unseated).toEqual([]);
    expect(proposal.ops).toHaveLength(9);
    expect(proposal.ops.some((op) => op.to!.elementId === tables[2]!.id)).toBe(false);
    expect(Object.keys(seats((await payload(scene)).assignments))).toHaveLength(1);

    const apply = (body: AutoseatProposalDto) =>
      scene.client.post<SeatingResultDto>(`${scene.base}/seating/batch`, {
        expectedRevision: body.revision,
        ops: body.ops,
      });
    await addElement(scene, { type: 'column' });
    const outdated = await apply(proposal);
    expect([outdated.status, errorCode(outdated)]).toEqual([409, 'stale_version']);

    const applied = await apply(await propose());
    expect(applied.status).toBe(200);
    const now = await payload(scene);
    expect(Object.keys(seats(now.assignments))).toHaveLength(10);
    const tableOf = new Map(now.assignments.map((x) => [x.guestId, x.seat!.elementId]));
    expect(tableOf.get(a!.guests[1]!)).toBe(tables[1]!.id);
    expect(tableOf.get(b!.guests[0]!)).not.toBe(tables[1]!.id);
  });
});

describe('plan limits', () => {
  it('counts five tables per wedding under parallel requests', async () => {
    // One race is sometimes won in order even without the wedding lock, so it runs three times.
    for (let round = 0; round < 3; round += 1) {
      const { scene, replies } = await tablesAtOnce();
      expect(replies.filter((r) => r.status === 201)).toHaveLength(5);
      expect(replies.filter((r) => errorCode(r) === 'plan_limit_reached')).toHaveLength(7);
      // Other elements are not tables.
      await addElement(scene, { type: 'stage' });
      const { limits } = await payload(scene);
      expect(limits).toEqual({
        maxTables: 5,
        tables: 5,
        readOnlyElementIds: [],
        seatingRules: false,
        autoseat: false,
      });
    }
  });

  it('keeps rules and autoseat for the full plan', async () => {
    const scene = await createScene(t, { full: false, households: [1, 1] });
    const rule = await scene.client.post(`${scene.base}/seating/rules`, {
      type: 'apart',
      members: scene.households.map((h) => ({ householdId: h.id })),
    });
    const auto = await scene.client.post(`${scene.base}/seating/autoseat`, {});
    expect([errorCode(rule), errorCode(auto)]).toEqual([
      'feature_unavailable',
      'feature_unavailable',
    ]);
  });

  it('makes tables over the limit read-only after a downgrade, never deleting them', async () => {
    const scene = await createScene(t, { households: [3] });
    const [a, b, c] = scene.households[0]!.guests as [string, string, string];
    const tables = [];
    for (let i = 0; i < 6; i += 1) tables.push(await addElement(scene, { x: 250 * i }));
    const extra = tables[5]!;
    await assign(scene, [{ guestId: a, to: seatAt(extra, 0) }]);
    await t.db.payment.updateMany({
      where: { weddingId: scene.weddingId },
      data: { status: 'refunded' },
    });
    expect((await payload(scene)).limits.readOnlyElementIds).toEqual([extra.id]);

    const path = (id: string) => `${scene.base}/floor/elements/${id}`;
    const edit = await ifMatch(scene.client, 'PATCH', path(extra.id), extra.revision, { x: 1 });
    const fill = await assign(scene, [{ guestId: b, to: seatAt(extra, 1) }]);
    const atTable = await scene.client.post(`${scene.base}/seating/at-table`, {
      elementId: extra.id,
      guestId: c,
    });
    expect([errorCode(edit), errorCode(fill), errorCode(atTable)]).toEqual(
      Array(3).fill('plan_limit_reached'),
    );
    expect(
      (await assign(scene, [{ guestId: a, expect: seatAt(extra, 0), to: seatAt(tables[0]!, 0) }]))
        .status,
    ).toBe(200);
    const first = tables[0]!;
    expect(
      (await ifMatch(scene.client, 'PATCH', path(first.id), first.revision, { x: 10 })).status,
    ).toBe(200);
    expect((await ifMatch(scene.client, 'DELETE', path(extra.id), extra.revision)).status).toBe(
      200,
    );

    await buyFull(t, scene.weddingId, scene.userId);
    expect((await payload(scene)).limits.maxTables).toBeNull();
  });
});
