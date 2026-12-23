/** One test for each line of the brief's tariff table, against the seeded plan numbers. */
import type { BrandDto } from '@wp/core/contracts/studio';
import type { CheckoutDto } from '@wp/core/contracts/billing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Plans } from '../../src/infra/plans.js';
import { couple, ok, type Fixture } from './fixtures.js';
import { addElement, createScene, type Scene } from './floor-fixtures.js';
import { errorCode, startTestApp, weddingInput, type Client, type TestApp } from './harness.js';
import { studio, studioWedding, subscribe, type Studio } from './studio-fixtures.js';

let t: TestApp;
let plans: Plans;
beforeAll(async () => {
  t = await startTestApp();
  plans = t.app.get(Plans);
});
afterAll(() => t.close());

const table = { type: 'round', x: 300, y: 300, w: 150, h: 150, seatCount: 8 };

async function buy(client: Client, weddingId: string) {
  const dto = await ok(
    client.post<CheckoutDto>(`/weddings/${weddingId}/billing/checkout`, {}),
    201,
  );
  const id = dto.url.slice(dto.url.lastIndexOf('/') + 1);
  await ok(client.post(`/billing/fake/checkouts/${id}/complete`));
  return dto.requestId;
}

const addTable = (scene: Scene, x: number) =>
  scene.client.post(`${scene.base}/floor/elements`, { type: 'round', x, y: 100 });

const generate = (f: Fixture, i: number) =>
  f.client.post(`${f.base}/ai/design`, { mood: `вечір ${i}`, locale: 'uk', templateKey: 'olive' });

/** Uses up the allowance without waiting for generations. */
const spend = (weddingId: string, count: number) =>
  t.db.aiGeneration.createMany({
    data: Array.from({ length: count }, (_, i) => ({
      weddingId,
      kind: 'design' as const,
      status: 'done' as const,
      inputHash: `spent-${i}`,
      input: {},
      provider: 'fake',
    })),
  });

const features = async (weddingId: string) => (await plans.forWedding(weddingId)).features;

const PAID = ['pdfExport', 'seatingRules', 'autoseat', 'budget', 'timeline'] as const;

describe('the couple plans', () => {
  it('free: five tables; full: no limit, and a refund keeps the tables read-only', async () => {
    const scene = await createScene(t, { full: false });
    for (let i = 0; i < 5; i += 1) await addElement(scene, { x: 250 * i });
    expect(errorCode(await addTable(scene, 1500))).toBe('plan_limit_reached');
    const requestId = await buy(scene.client, scene.weddingId);
    expect((await addTable(scene, 1500)).status).toBe(201);

    await ok(scene.client.post('/billing/fake/events', { type: 'refund.created', requestId }));
    expect(await t.db.floorElement.count({ where: { weddingId: scene.weddingId } })).toBe(6);
    expect(errorCode(await addTable(scene, 1800))).toBe('plan_limit_reached');
  });

  it('free: 3 AI generations; full: 30', async () => {
    const f = await couple(t, 'quota-ai@example.test');
    await spend(f.weddingId, 3);
    expect(errorCode(await generate(f, 1))).toBe('plan_limit_reached');
    await buy(f.client, f.weddingId);
    expect((await generate(f, 2)).status).toBe(200);
    await t.db.aiGeneration.deleteMany({ where: { weddingId: f.weddingId } });
    await spend(f.weddingId, 30);
    expect(errorCode(await generate(f, 3))).toBe('plan_limit_reached');
  });

  it('PDF, rules, autoseat, budget and timeline come with the full plan', async () => {
    const f = await couple(t, 'quota-features@example.test');
    const free = await features(f.weddingId);
    expect(PAID.map((key) => free[key])).toEqual(PAID.map(() => false));
    for (const key of PAID) {
      await expect(plans.assertFeature(f.weddingId, key)).rejects.toMatchObject({
        code: 'feature_unavailable',
      });
    }
    await buy(f.client, f.weddingId);
    const full = await features(f.weddingId);
    expect(PAID.map((key) => full[key])).toEqual(PAID.map(() => true));
  });

  it('free: rules and autoseat are refused by the seating routes; full: accepted', async () => {
    const scene = await createScene(t, { full: false, households: [1, 1] });
    await addElement(scene, { x: 100 });
    const rule = () =>
      scene.client.post(`${scene.base}/seating/rules`, {
        type: 'apart',
        members: scene.households.map((h) => ({ householdId: h.id })),
      });
    const autoseat = () => scene.client.post(`${scene.base}/seating/autoseat`, {});
    expect([errorCode(await rule()), errorCode(await autoseat())]).toEqual([
      'feature_unavailable',
      'feature_unavailable',
    ]);
    await buy(scene.client, scene.weddingId);
    expect([(await rule()).status, (await autoseat()).status]).toEqual([201, 200]);
  });

  it('free: the guest site carries our watermark; full: it does not', async () => {
    const f = await couple(t, 'quota-mark@example.test');
    const watermark = async () =>
      (await ok(f.client.get<{ watermark: boolean }>(`${f.base}/site`))).watermark;
    expect(await watermark()).toBe(true);
    await buy(f.client, f.weddingId);
    expect(await watermark()).toBe(false);
  });
});

const createWedding = (s: Studio) => s.client.post(`${s.base}/weddings`, weddingInput);
const createHall = (s: Studio) =>
  s.client.post(`${s.base}/halls`, { name: 'Зала', elements: [table] });
const invite = (s: Studio, n: number) =>
  s.client.post(`${s.base}/team/invites`, { email: `seat${n}-${s.studioId}@example.test` });

describe('the studio plans', () => {
  it('Start: ten active weddings; Pro: no limit', async () => {
    const s = await studio(t, 'studio_start');
    for (let i = 0; i < 10; i += 1) await studioWedding(s);
    expect(errorCode(await createWedding(s))).toBe('plan_limit_reached');
    await subscribe(t, s.studioId, 'studio_pro');
    expect((await createWedding(s)).status).toBe(201);
  });

  it('hall templates: from Pro', async () => {
    const s = await studio(t, 'studio_start');
    expect(errorCode(await createHall(s))).toBe('feature_unavailable');
    for (const plan of ['studio_pro', 'studio_brand'] as const) {
      await subscribe(t, s.studioId, plan);
      expect((await createHall(s)).status).toBe(201);
    }
  });

  it.each([
    ['studio_start', 1],
    ['studio_pro', 3],
    ['studio_brand', 10],
  ] as const)('%s: a team of %i', async (plan, size) => {
    const s = await studio(t, plan);
    for (let n = 1; n < size; n += 1) expect((await invite(s, n)).status).toBe(201);
    expect(errorCode(await invite(s, size))).toBe('plan_limit_reached');
  });

  it('own brand, subdomain and no "powered by": Brand only', async () => {
    const s = await studio(t, 'studio_pro');
    const patch = () => s.client.patch(`${s.base}/brand`, { subdomain: 'quota-brand' });
    expect(errorCode(await patch())).toBe('feature_unavailable');
    expect((await plans.forStudio(s.studioId))!.features.hidePoweredBy).toBe(false);
    await subscribe(t, s.studioId, 'studio_brand');
    expect((await patch()).status).toBe(200);
    const brand = () => ok(t.client().get<BrandDto>('/public/brand/quota-brand'));
    expect((await brand()).poweredBy).toBe(false);
    await subscribe(t, s.studioId, 'studio_pro');
    expect((await brand()).poweredBy).toBe(true);
  });

  it('wedding couples of a paying studio get the full plan', async () => {
    const s = await studio(t, 'studio_start');
    const weddingId = await studioWedding(s);
    expect((await plans.forWedding(weddingId)).source).toBe('studio');
    const reply = await s.client.post(`/weddings/${weddingId}/billing/checkout`, {});
    // The couple pays for their own plan; the organiser only sees it.
    expect(errorCode(reply)).toBe('forbidden');
  });
});
