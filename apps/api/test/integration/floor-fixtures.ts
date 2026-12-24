import type { ElementDto, ElementResultDto, FloorPayloadDto } from '@wp/core/contracts/floor';
import { expect } from 'vitest';
import { weddingInput, type Client, type Reply, type TestApp } from './harness.js';

let serial = 0;

export async function signUp(t: TestApp): Promise<{ client: Client; userId: string }> {
  serial += 1;
  const client = t.client({ ip: `10.1.${serial % 250}.${(serial * 7) % 250}` });
  const userId = await client.register(`floor${serial}@example.test`);
  return { client, userId };
}

export interface Scene {
  client: Client;
  userId: string;
  weddingId: string;
  eventId: string;
  /** `/weddings/{id}/events/{id}` */
  base: string;
  /** Guest ids per household, in household order. */
  households: { id: string; guests: string[] }[];
}

export async function addGuests(t: TestApp, scene: Scene, sizes: number[]): Promise<void> {
  const { weddingId, eventId } = scene;
  const start = scene.households.length;
  const added = sizes.map((size, i) => {
    const id = `${eventId}-h${start + i}`;
    return { id, guests: Array.from({ length: size }, (_, k) => `${id}-g${k}`) };
  });
  await t.db.household.createMany({
    data: added.map((h) => ({ id: h.id, publicId: `${h.id}-p`, weddingId, name: h.id })),
  });
  await t.db.householdEventInvite.createMany({
    data: added.map((h) => ({ householdId: h.id, eventId })),
  });
  await t.db.guest.createMany({
    data: added.flatMap((h) =>
      h.guests.map((id, position) => ({
        id,
        weddingId,
        householdId: h.id,
        firstName: `Guest${position}`,
        lastName: 'Test',
        position,
      })),
    ),
  });
  scene.households.push(...added);
}

export async function addEvent(t: TestApp, weddingId: string): Promise<string> {
  serial += 1;
  const event = await t.db.event.create({
    data: {
      id: `event${serial}`,
      weddingId,
      kind: 'banquet',
      date: new Date('2030-06-15'),
      startTime: '16:00',
    },
  });
  return event.id;
}

export interface SceneOptions {
  full?: boolean;
  households?: number[];
  hall?: { widthCm?: number; heightCm?: number };
}

/** A couple with one wedding, one banquet event and its plan. */
export async function createScene(t: TestApp, options: SceneOptions = {}): Promise<Scene> {
  const { client, userId } = await signUp(t);
  const created = await client.post<{ id: string }>('/weddings', weddingInput);
  expect(created.status).toBe(201);
  const weddingId = created.body.id;
  if (options.full !== false) await buyFull(t, weddingId, userId);
  const eventId = await addEvent(t, weddingId);
  const base = `/weddings/${weddingId}/events/${eventId}`;
  const scene: Scene = { client, userId, weddingId, eventId, base, households: [] };
  await addGuests(t, scene, options.households ?? []);
  const plan = await client.request('PUT', `${base}/floor`, options.hall ?? {});
  expect(plan.status).toBe(200);
  return scene;
}

export async function buyFull(t: TestApp, weddingId: string, userId: string): Promise<void> {
  serial += 1;
  await t.db.payment.create({
    data: {
      weddingId,
      userId,
      planKey: 'couple_full',
      interval: 'once',
      currency: 'UAH',
      amountMinor: 99900,
      status: 'paid',
      provider: 'fake',
      requestId: `floor-payment-${serial}`,
    },
  });
}

export const ifMatch = <T = unknown>(
  client: Client,
  method: string,
  path: string,
  revision: number,
  body?: unknown,
): Promise<Reply<T>> => client.request<T>(method, path, body, { 'if-match': `"${revision}"` });

export async function addElement(
  scene: Scene,
  body: Record<string, unknown> = {},
  client = scene.client,
): Promise<ElementDto> {
  const reply = await client.post<ElementResultDto>(`${scene.base}/floor/elements`, {
    type: 'round',
    x: 500,
    y: 500,
    ...body,
  });
  expect(reply.status, JSON.stringify(reply.body)).toBe(201);
  return reply.body.element;
}

export async function payload(scene: Scene, client = scene.client): Promise<FloorPayloadDto> {
  const reply = await client.get<FloorPayloadDto>(`${scene.base}/floor`);
  expect(reply.status).toBe(200);
  return reply.body;
}

/** `guestId -> "elementId:seatIndex"` for seated guests. */
export const seats = (assignments: FloorPayloadDto['assignments']) =>
  Object.fromEntries(
    assignments.flatMap((a) =>
      a.seat ? [[a.guestId, `${a.seat.elementId}:${a.seat.seatIndex}`]] : [],
    ),
  );

export const seatAt = (element: { id: string }, seatIndex: number) => ({
  elementId: element.id,
  seatIndex,
});

export const assign = (
  scene: Scene,
  ops: { guestId: string; expect?: unknown; to: unknown }[],
  client = scene.client,
) =>
  client.post(`${scene.base}/seating/batch`, {
    ops: ops.map(({ guestId, expect: from = null, to }) => ({ guestId, expect: from, to })),
  });
