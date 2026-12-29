import { execFileSync } from 'node:child_process';
import { createHmac, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { deriveLinkToken, hashToken } from '@wp/core/tokens';
import type { ExportDto, ExportListDto } from '@wp/core/contracts/print';
import type {
  PublicRoleTimelineDto,
  TimelineDto,
  TimelineShareDto,
} from '@wp/core/contracts/timeline';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PrintDataLoader } from '../../src/modules/print/data.js';
import { ok } from './fixtures.js';
import { pdfFacts } from './pdf-reader.js';
import { createScene, type Scene } from './floor-fixtures.js';
import { errorCode, startTestApp, type Reply, type TestApp } from './harness.js';
import { reviewed } from './timeline-fixtures.js';
import { EXPORT_POLL_MS, exported, fetchFile, unavailableBrowser } from './print-fixtures.js';
import { join, person, weddingTeam, type Person } from './studio-fixtures.js';

let t: TestApp;
let scene: Scene;
let couple: Person;
let base: string;

beforeAll(async () => {
  // legacy-timeline.txt was recorded under the old default product name.
  t = await startTestApp({ env: { BRAND_NAME: 'Wedding Planner' } });
});
afterAll(() => t.close());
afterEach(() => {
  vi.useRealTimers();
});

const refused = (reply: Reply) => [reply.status, errorCode(reply)];
const timeline = async () => (await scene.client.get<TimelineDto>(base)).body;
const own = async () => (await timeline()).events.find((e) => e.id === scene.eventId)!;
const times = async () =>
  (await own()).items.map((i) => `${i.title} ${i.dayOffset ? '+1 ' : ''}${i.startTime}`);
const add = async (title: string, startTime: string, more: object = {}) => {
  const reply = await scene.client.post<{ id: string }>(`${base}/items`, {
    eventId: scene.eventId,
    title,
    startTime,
    ...more,
  });
  expect(reply.status, JSON.stringify(reply.body)).toBe(201);
  return reply.body.id;
};

describe('the day plan', () => {
  let ceremony: string;
  let dinner: string;
  let cake: string;

  beforeAll(async () => {
    scene = await createScene(t);
    await t.db.user.update({ where: { id: scene.userId }, data: { emailVerifiedAt: new Date() } });
    couple = { client: scene.client, userId: scene.userId, email: '' };
    base = `/weddings/${scene.weddingId}/timeline`;
    cake = await add('Торт', '23:30', { durationMin: 30 });
    ceremony = await add('Церемонія', '15:00', { durationMin: 60, responsible: 'Ірина' });
    dinner = await add('Банкет', '17:00', { durationMin: 180, responsible: 'Кухня' });
  });

  it('lists by time and points at overlaps', async () => {
    expect(await times()).toEqual(['Церемонія 15:00', 'Банкет 17:00', 'Торт 23:30']);
    const photos = await add('Фото', '15:30', { responsible: 'Ірина' });
    expect((await own()).overlaps).toEqual([
      { itemIds: [ceremony, photos], sameResponsible: true },
    ]);
    expect((await scene.client.request('DELETE', `${base}/items/${photos}`)).status).toBe(204);
  });

  it('shifts what follows, past midnight if need be', async () => {
    const shifted = await scene.client.post(`${base}/shift`, { itemId: dinner, minutes: 45 });
    expect(shifted.status).toBe(204);
    expect(await times()).toEqual(['Церемонія 15:00', 'Банкет 17:45', 'Торт +1 00:15']);
    await scene.client.patch(`${base}/items/${dinner}`, {
      startTime: '17:00',
      shiftFollowing: true,
    });
    expect(await times()).toEqual(['Церемонія 15:00', 'Банкет 17:00', 'Торт 23:30']);
    await scene.client.patch(`${base}/items/${dinner}`, { startTime: '17:15' });
    expect(await times()).toEqual(['Церемонія 15:00', 'Банкет 17:15', 'Торт 23:30']);
    const gone = await scene.client.post(`${base}/shift`, { itemId: ceremony, minutes: -1440 });
    expect(refused(gone)).toEqual([400, 'validation_failed']);
  });

  it('reorders and keeps the pauses', async () => {
    const order = { eventId: scene.eventId, itemIds: [dinner, ceremony, cake] };
    expect((await scene.client.post(`${base}/reorder`, order)).status).toBe(204);
    expect((await own()).items.map((i) => i.id)).toEqual(order.itemIds);
    expect((await own()).items[0]!.startTime).toBe('15:00');
    const stale = await scene.client.post(`${base}/reorder`, {
      eventId: scene.eventId,
      itemIds: [dinner, ceremony],
    });
    expect(refused(stale)).toEqual([409, 'conflict']);
  });

  it('counts in wedding time on both sides of the clock change', async () => {
    // Clocks in Kyiv go forward on the night to 31 March 2030.
    await t.db.event.update({
      where: { id: scene.eventId },
      data: { date: new Date('2030-03-30') },
    });
    const night = await add('Ранок', '10:00', { dayOffset: 1 });
    const event = await own();
    expect(event.zone).toMatchObject({ timezone: 'Europe/Kyiv', offsetMinutes: 120 });
    expect(event.items[0]!.startsAt).toBe('2030-03-30T13:00:00.000Z');
    expect(event.items.find((i) => i.id === night)!.startsAt).toBe('2030-03-31T07:00:00.000Z');
    await scene.client.request('DELETE', `${base}/items/${night}`);
    await t.db.event.update({
      where: { id: scene.eventId },
      data: { date: new Date('2030-06-15') },
    });
    expect((await own()).zone).toMatchObject({ offsetMinutes: 180, label: 'GMT+3' });
  });

  it('is shared by a link that shows the plan and nothing else', async () => {
    // Role links close after the event (2030). Earlier than any real start of this run, so the
    // session the scene opened before stays valid.
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-06-15T12:00:00Z') });
    const body = await reviewed(scene.client, `${base}/shares`, {
      label: 'Фотограф',
      role: 'photographer',
      blocks: ['timeline', 'addresses'],
      contactIds: [],
    });
    const created = await scene.client.post<TimelineShareDto>(`${base}/shares`, body);
    expect(created.status).toBe(201);
    const token = created.body.url!.split('/t/')[1]!;
    expect(created.body.url).toBe(`${t.config.webOrigin}/t/${token}`);
    const listed = await scene.client.get<TimelineShareDto[]>(`${base}/shares`);
    expect(listed.body[0]!.url).toBe(created.body.url);
    expect((await t.db.timelineShare.findFirstOrThrow()).tokenHash).not.toContain(token);

    const open = () => t.client().get<PublicRoleTimelineDto>(`/public/timeline-shares/${token}`);
    const seen = await open();
    expect(seen.status).toBe(200);
    expect(Object.keys(seen.body.events![0]!.items[0]!).sort()).toEqual(
      [
        'dayOffset',
        'description',
        'durationMin',
        'location',
        'startTime',
        'startsAt',
        'title',
      ].sort(),
    );
    // Without a studio the page is the product's own.
    expect(seen.body.brand).toMatchObject({ source: 'neutral', poweredBy: true });
    const raw = JSON.stringify(seen.body);
    expect(raw).not.toContain(scene.weddingId);
    expect(raw).not.toContain(ceremony);

    const contact = await scene.client.post<{ id: string }>(`${base}/contacts`, {
      requestId: crypto.randomUUID(),
      source: 'manual',
      name: 'Private coordinator',
      role: 'coordinator',
      phone: '+380671231245',
    });
    expect(contact.status).toBe(201);
    const assigned = await scene.client.patch(`${base}/items/${ceremony}`, {
      responsibleContactId: contact.body.id,
    });
    expect(assigned.status).toBe(204);
    expect((await own()).items.find((item) => item.id === ceremony)).toMatchObject({
      responsible: 'Ірина',
      responsibleContact: { id: contact.body.id, name: 'Private coordinator' },
    });
    expect(JSON.stringify((await open()).body)).toBe(raw);

    const revoked = await scene.client.request('DELETE', `${base}/shares/${created.body.id}`);
    expect(revoked.status).toBe(204);
    expect(refused(await open())).toEqual([410, 'link_revoked']);
    const unknown = await t.client().get(`/public/timeline-shares/${'a'.repeat(22)}`);
    expect(unknown.status).toBe(404);
    expect(unknown.body).toEqual({ error: { code: 'not_found', message: 'not_found' } });
  });

  it('lets a helper of the section edit, and others not at all', async () => {
    const helper = await person(t, 'time-helper');
    await join(t, couple, weddingTeam(scene.weddingId), helper, {
      kind: 'helper',
      sections: ['timeline'],
    });
    const item = { eventId: scene.eventId, title: 'Танець', startTime: '21:00' };
    expect((await helper.client.post(`${base}/items`, item)).status).toBe(201);
    const other = await person(t, 'guest-helper');
    await join(t, couple, weddingTeam(scene.weddingId), other, {
      kind: 'helper',
      sections: ['guests'],
    });
    expect(refused(await other.client.get(base))).toEqual([403, 'forbidden']);
    const stranger = await person(t, 'stranger');
    expect((await stranger.client.get(base)).status).toBe(404);
  });

  it('needs the full plan to change or share', async () => {
    const free = await createScene(t, { full: false });
    const path = `/weddings/${free.weddingId}/timeline`;
    expect((await free.client.get<TimelineDto>(path)).body).toMatchObject({
      included: false,
      canWrite: false,
    });
    const shared = await free.client.post(`${path}/shares`, {
      label: 'x',
      role: 'other',
      blocks: ['timeline'],
      contactIds: [],
      requestId: randomUUID(),
      fingerprint: 'a'.repeat(64),
    });
    expect(refused(shared)).toEqual([403, 'feature_unavailable']);
  });
});

it('preserves the serialized public response with a linked contact', async () => {
  const other = await createScene(t);
  const path = `/weddings/${other.weddingId}/timeline`;
  const { client, eventId } = other;
  const created = await client.post<{ id: string }>(`${path}/contacts`, {
    requestId: crypto.randomUUID(),
    source: 'manual',
    role: 'host',
    name: 'Hidden name',
    phone: '+380670013945',
  });
  expect(created.status).toBe(201);
  const contact = created.body;
  const item = await client.post<{ id: string }>(`${path}/items`, {
    eventId,
    startTime: '15:00',
    title: 'Welcome',
    responsible: 'Host',
    responsibleContactId: contact.id,
  });
  expect(item.status).toBe(201);
  expect(await t.db.timelineItem.findUniqueOrThrow({ where: { id: item.body.id } })).toMatchObject({
    responsibleContactId: contact.id,
  });
  const id = randomUUID();
  const keyring = t.config.inviteKeyring;
  const token = deriveLinkToken(keyring, 'timeline', id, 1);
  await t.db.timelineShare.create({
    data: {
      id,
      weddingId: other.weddingId,
      eventId,
      label: 'Guest',
      tokenHash: hashToken(token),
      keyVersion: keyring.currentVersion,
    },
  });
  const response = await fetch(`${t.url}/api/v1/public/timeline-shares/${token}`);
  expect(response.status).toBe(200);
  expect(await response.text()).toBe(
    readFileSync(new URL('./legacy-timeline.txt', import.meta.url), 'utf8'),
  );
});

describe('the day plan as a document', () => {
  let documentScene: Scene;
  let owner: Person;
  let file: ExportDto;
  let unavailable: string | undefined;
  const addItem = (title: string, responsibleContactId?: string) =>
    ok(
      documentScene.client.post('/weddings/' + documentScene.weddingId + '/timeline/items', {
        eventId: documentScene.eventId,
        title,
        startTime: '15:00',
        responsible: 'Stage manager',
        responsibleContactId,
      }),
      201,
    );
  const exports = () => `/weddings/${documentScene.weddingId}/exports`;
  const listed = async () =>
    (await documentScene.client.get<ExportListDto>(exports())).body.exports.find(
      (e) => e.id === file.id,
    )!;

  beforeAll(async () => {
    documentScene = await createScene(t);
    const { userId, client, weddingId } = documentScene;
    await t.db.user.update({ where: { id: userId }, data: { emailVerifiedAt: new Date() } });
    owner = { userId, client, email: '' };
    const contact = await ok(
      client.post<{ id: string }>('/weddings/' + weddingId + '/timeline/contacts', {
        requestId: randomUUID(),
        source: 'manual',
        name: 'HiddenCoordinator',
        role: 'coordinator',
        phone: '+380671231245',
        email: 'hidden@example.test',
        privateNote: 'SecretNote',
        company: 'SecretCompany',
        callFor: 'SecretPurpose',
      }),
      201,
    );
    await addItem('Welcome', contact.id);
  });

  it('knows the zone of the wedding, so the caption can name the city', async () => {
    const events = await t.app.get(PrintDataLoader).timeline({
      weddingId: documentScene.weddingId,
      timezone: 'Europe/Kyiv',
      locale: 'uk',
      eventId: null,
      versionId: null,
      dietary: false,
    });
    expect(events).toMatchObject([{ items: [{ title: 'Welcome', responsible: 'Stage manager' }] }]);
    for (const event of events) expect(event).toMatchObject({ timezone: 'Europe/Kyiv' });
  });

  describe('printed PDF', () => {
    beforeAll(async () => {
      unavailable = await unavailableBrowser(t);
    }, 60_000);

    beforeAll(async () => {
      if (unavailable) return;
      file = await exported(documentScene, { kind: 'timeline' });
      expect(file).toMatchObject({ status: 'done', containsSensitive: false });
    }, EXPORT_POLL_MS + 10_000);

    beforeEach((context) => {
      if (unavailable) context.skip(unavailable);
    });

    it('prints A4 with the free-text responsibility and no linked contact details', async () => {
      const { response, data } = await fetchFile(
        t,
        documentScene.client,
        (await listed()).downloadUrl!,
      );
      expect(response.status).toBe(200);
      const [page] = pdfFacts(data).pages;
      expect(page!.widthMm).toBeCloseTo(210, 0);
      expect(page!.heightMm).toBeCloseTo(297, 0);
      const text = execFileSync('pdftotext', ['-', '-'], { input: data, encoding: 'utf8' }).replace(
        /\s+/g,
        ' ',
      );
      expect(text).toContain('Stage manager');
      expect(text).not.toMatch(
        /HiddenCoordinator|380671231245|hidden@example|SecretNote|SecretCompany|SecretPurpose/i,
      );
    });

    it('is closed to a helper who may print but not see the timeline', async () => {
      const helper = await person(t, 'print-only');
      await join(t, owner, weddingTeam(documentScene.weddingId), helper, {
        kind: 'helper',
        sections: ['print'],
      });
      const list = await helper.client.get<ExportListDto>(exports());
      expect(list.body.exports.map((e) => e.id)).not.toContain(file.id);
      expect(refused(await helper.client.get(`${exports()}/${file.id}`))).toEqual([
        403,
        'forbidden',
      ]);
      // Even with a link signed for this helper, as one made before the right was taken away.
      const own = await t.db.exportJob.findUniqueOrThrow({ where: { id: file.id } });
      const expires = Date.now() + 60_000;
      const signature = createHmac('sha256', t.config.appSecret)
        .update(`export-download:${own.id}:${helper.userId}:${expires}`)
        .digest('base64url');
      const download = await fetchFile(
        t,
        helper.client,
        `/api/v1${exports()}/${file.id}/download?expires=${expires}&signature=${signature}`,
      );
      expect(download.response.status).toBe(403);
      const removal = await helper.client.request('DELETE', `${exports()}/${file.id}`);
      expect(refused(removal)).toEqual([403, 'forbidden']);
      expect((await listed()).downloadUrl).not.toBeNull();
    });

    it('is marked as outdated once the plan of the day changes', async () => {
      expect((await listed()).outdated).toBe(false);
      await addItem('Салют');
      expect((await listed()).outdated).toBe(true);
    });
  });
});
