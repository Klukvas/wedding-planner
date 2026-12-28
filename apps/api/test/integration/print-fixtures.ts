/** A seated wedding and helpers for following an export to its file. */
import type { ExportDto } from '@wp/core/contracts/print';
import { expect } from 'vitest';
import { ExportWorker } from '../../src/modules/print/export.worker.js';
import { createScene, type Scene, type SceneOptions } from './floor-fixtures.js';
import type { Client, TestApp } from './harness.js';

export interface SeatedScene extends Scene {
  tables: string[];
  guests: string[];
}

const NAMES: [string, string][] = [
  ['Олександра-Вікторія', 'Христофорова-Задніпрянська'],
  ['Małgorzata', 'Brzęczyszczykiewicz-Wiśniewska'],
  ['Костянтин-Володимир', 'Великодворський-Ярославенко'],
  ['Grzegorz', 'Świętochowski'],
  ['Єлизавета', 'Ґудзь'],
];

/** `guests` people in households of three, seated nine to a table in rows of five tables. */
export async function seatedScene(
  t: TestApp,
  guests: number,
  options: SceneOptions = {},
): Promise<SeatedScene> {
  const households = Array.from({ length: Math.ceil(guests / 3) }, (_, i) =>
    Math.min(3, guests - i * 3),
  );
  const scene = await createScene(t, {
    hall: { widthCm: 2000, heightCm: 1500 },
    ...options,
    households,
  });
  const ids = scene.households.flatMap((h) => h.guests);
  for (const [i, id] of ids.entries()) {
    const [firstName, lastName] = NAMES[i % NAMES.length]!;
    await t.db.guest.update({ where: { id }, data: { firstName, lastName } });
  }
  const plan = await t.db.floorPlan.findUniqueOrThrow({ where: { eventId: scene.eventId } });
  const tables = Array.from({ length: Math.ceil(guests / 9) }, (_, i) => `${scene.eventId}-t${i}`);
  await t.db.floorElement.createMany({
    data: tables.map((id, i) => ({
      id,
      weddingId: scene.weddingId,
      planId: plan.id,
      type: 'round' as const,
      x: 250 + (i % 5) * 370,
      y: 220 + Math.floor(i / 5) * 340,
      w: 150,
      h: 150,
      seatCount: 9,
      tableLabel: String(i + 1),
    })),
  });
  await t.db.seatAssignment.createMany({
    data: ids.map((guestId, i) => ({
      weddingId: scene.weddingId,
      eventId: scene.eventId,
      guestId,
      elementId: tables[Math.floor(i / 9)]!,
      seatIndex: i % 9,
    })),
  });
  return { ...scene, tables, guests: ids };
}

export async function unavailableBrowser(t: TestApp): Promise<string | undefined> {
  const worker = t.app.get(ExportWorker);
  try {
    await worker.browser.instance();
  } catch (error) {
    const message = String(error);
    if (
      process.env.CI !== undefined ||
      !message.includes('browserType.launch:') ||
      !message.includes('kill EPERM') ||
      !message.includes('signal=SIGABRT')
    )
      throw error;
    return 'Chromium launch blocked by the sandbox (kill EPERM, SIGABRT)';
  }
}

export const EXPORT_POLL_MS = 90_000;

export async function finished(client: Client, weddingId: string, id: string): Promise<ExportDto> {
  const deadline = performance.now() + EXPORT_POLL_MS;
  while (performance.now() < deadline) {
    const reply = await client.get<ExportDto>(`/weddings/${weddingId}/exports/${id}`);
    expect(reply.status).toBe(200);
    if (reply.body.status === 'done' || reply.body.status === 'failed') return reply.body;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('The export did not finish');
}

export async function exported(
  scene: Scene,
  body: Record<string, unknown>,
  client = scene.client,
): Promise<ExportDto> {
  const reply = await client.post<ExportDto>(`/weddings/${scene.weddingId}/exports`, body);
  expect(reply.status, JSON.stringify(reply.body)).toBe(202);
  return finished(client, scene.weddingId, reply.body.id);
}

/** A request whose answer is a file; `path` is as the API returns it, with its prefix. */
export async function fetchFile(t: TestApp, client: Client, path: string) {
  const response = await fetch(`${t.url}${path}`, {
    headers: { cookie: [...client.cookies].map(([k, v]) => `${k}=${v}`).join('; ') },
  });
  return { response, data: Buffer.from(await response.arrayBuffer()) };
}
