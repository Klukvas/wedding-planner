/** Household history, the guest list export, taking a companion back and the demo feed. */
import { householdHistorySchema } from '@wp/core/contracts/history';
import { guestViewSchema, type GuestViewDto } from '@wp/core/contracts/rsvp';
import ExcelJS from 'exceljs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  addHousehold,
  couple,
  linkOf,
  ok,
  openLink,
  type Fixture,
  type Guest,
} from './fixtures.js';
import { errorCode, startTestApp, type Client, type TestApp } from './harness.js';

let t: TestApp;
let f: Fixture;
beforeAll(async () => {
  t = await startTestApp();
  f = await couple(t, 'data@example.test');
});
afterAll(() => t.close());

async function answer(guest: Guest, extra: object = {}): Promise<GuestViewDto> {
  const view = await guest.view();
  return guestViewSchema.parse(
    await ok(
      guest.client.request('PUT', `/guest/${guest.publicId}/rsvp`, {
        householdPublicId: view.householdPublicId,
        householdVersion: view.householdVersion,
        idempotencyKey: `answer-${Math.random()}`,
        locale: 'uk',
        guests: view.guests.map((g) => ({
          guestId: g.id,
          responses: [{ eventId: f.events.ceremony, status: 'attending' }],
        })),
        ...extra,
      }),
    ),
  );
}

const remove = (guest: Guest, view: GuestViewDto, guestId: string) =>
  guest.client.post<GuestViewDto>(`/guest/${guest.publicId}/plus-ones/remove`, {
    householdPublicId: view.householdPublicId,
    householdVersion: view.householdVersion,
    guestId,
  });

const companion = (firstName: string, extra: object = {}) => ({
  plusOnes: [
    {
      firstName,
      ageGroup: 'adult',
      responses: [{ eventId: f.events.ceremony, status: 'attending' }],
      ...extra,
    },
  ],
});

async function helper(sections: string[]): Promise<Client> {
  const client = t.client();
  const userId = await client.register(`helper-${sections.join('-')}@example.test`);
  await t.db.weddingMember.create({
    data: { weddingId: f.weddingId, userId, role: 'helper', sections },
  });
  return client;
}

describe('a companion taken back', () => {
  it('is soft deleted, loses the seat and stays in the history', async () => {
    const { id } = await addHousehold(f, {
      guests: [{ firstName: 'Анна', lastName: 'Коваль' }],
      plusOnesAllowed: 1,
    });
    const guest = await openLink(t, await linkOf(f, id));
    const view = await answer(
      guest,
      companion('Супутник', {
        dietary: { text: 'арахіс', consent: true },
      }),
    );
    const plus = view.guests.find((g) => g.isPlusOne)!;
    const plan = await t.db.floorPlan.create({
      data: {
        weddingId: f.weddingId,
        eventId: f.events.ceremony,
        widthCm: 1000,
        heightCm: 1000,
        gridCm: 20,
      },
    });
    const table = await t.db.floorElement.create({
      data: {
        weddingId: f.weddingId,
        planId: plan.id,
        type: 'round',
        x: 200,
        y: 200,
        w: 180,
        h: 180,
        seatCount: 8,
        tableLabel: '7',
      },
    });
    await t.db.seatAssignment.create({
      data: {
        weddingId: f.weddingId,
        eventId: f.events.ceremony,
        guestId: plus.id,
        elementId: table.id,
        seatIndex: 0,
      },
    });

    const named = view.guests.find((g) => !g.isPlusOne)!;
    expect(errorCode(await remove(guest, view, named.id))).toBe('forbidden');
    const contact = await ok(
      f.client.post<{ id: string }>(`${f.base}/timeline/contacts`, {
        requestId: crypto.randomUUID(),
        source: 'guest',
        name: 'Супутник',
        phoneE164: null,
        role: 'other',
        guestId: plus.id,
      }),
      201,
    );
    const after = guestViewSchema.parse(await ok(remove(guest, view, plus.id)));
    expect(await t.db.dayContact.count({ where: { id: contact.id } })).toBe(0);
    expect(
      await t.db.deletionRequest.count({ where: { dayContactId: contact.id, guestId: plus.id } }),
    ).toBe(1);
    expect(after.guests.map((g) => g.id)).toEqual([named.id]);
    expect(after.plusOnes.remaining).toBe(1);
    const stored = await t.db.guest.findUniqueOrThrow({
      where: { id: plus.id },
      include: { assignments: true, responses: true, dietaryNote: true },
    });
    expect(stored.deletedAt).not.toBeNull();
    expect(stored.assignments.map((a) => a.elementId)).toEqual([null]);
    expect(stored.responses).toHaveLength(1);
    expect(stored.dietaryNote?.text ?? null).toBeNull();

    const history = householdHistorySchema.parse(
      await ok(f.client.get(`${f.base}/households/${id}/history`)),
    );
    expect(JSON.stringify(history)).toContain('"field":"plusOne","from":"Супутник","to":null');
  });

  it('cannot be removed after the deadline', async () => {
    const { id } = await addHousehold(f, {
      guests: [{ firstName: 'Богдан' }],
      plusOnesAllowed: 1,
    });
    const guest = await openLink(t, await linkOf(f, id));
    const view = await answer(guest, companion('Друг'));
    const set = (rsvpDeadline: Date | null) =>
      t.db.wedding.update({ where: { id: f.weddingId }, data: { rsvpDeadline } });
    await set(new Date('2020-01-01'));
    const reply = await remove(guest, view, view.guests.find((g) => g.isPlusOne)!.id);
    expect(errorCode(reply)).toBe('deadline_passed');
    await set(null);
  });
});

describe('household history', () => {
  it('merges answers, sends and links, pages them and hides dietary data', async () => {
    const { id } = await addHousehold(f, { guests: [{ firstName: 'Віра' }] });
    const guest = await openLink(t, await linkOf(f, id));
    await ok(f.client.post(`${f.base}/households/${id}/deliveries`, { channel: 'viber' }));
    const view = await answer(guest);
    await answer(guest, {
      guests: [
        {
          guestId: view.guests[0]!.id,
          responses: [],
          dietary: { text: 'глютен', consent: true },
        },
      ],
    });
    const read = async (client: Client, query = '') =>
      householdHistorySchema.parse(
        await ok(client.get(`${f.base}/households/${id}/history${query}`)),
      );
    const all = await read(f.client);
    expect(all.entries.map((e) => e.kind).sort()).toEqual([
      'delivery',
      'link',
      'response',
      'response',
    ]);
    const paged: string[] = [];
    let before: string | null = null;
    do {
      const page = await read(f.client, `?limit=1${before ? `&before=${before}` : ''}`);
      paged.push(...page.entries.map((e) => e.id));
      before = page.nextBefore;
    } while (before);
    expect(paged).toEqual(all.entries.map((e) => e.id));

    const limited = await read(await helper(['guests']));
    expect(JSON.stringify(limited)).not.toContain('dietary');
    expect(limited.entries.map((e) => e.kind)).toEqual(['response']);
  });
});

describe('guest list export', () => {
  const download = async (client: Client, query: string) => {
    const response = await fetch(`${t.url}/api/v1${f.base}/guests/export${query}`, {
      headers: { cookie: [...client.cookies].map(([k, v]) => `${k}=${v}`).join('; ') },
    });
    return {
      status: response.status,
      name: response.headers.get('content-disposition') ?? '',
      body: Buffer.from(await response.arrayBuffer()),
    };
  };

  it('streams answers as CSV with formulas escaped and no dietary column', async () => {
    const { id } = await addHousehold(f, {
      name: '=HYPERLINK("x")',
      phone: '+380671234567',
      guests: [{ firstName: 'Галина', lastName: 'Мороз', needsTransfer: true }],
    });
    const guest = await openLink(t, await linkOf(f, id));
    const view = await answer(guest);
    await answer(guest, {
      guests: [
        { guestId: view.guests[0]!.id, responses: [], dietary: { text: 'соя', consent: true } },
      ],
    });
    const file = await download(f.client, '?format=csv');
    expect(file.status).toBe(200);
    expect(file.name).toMatch(/filename="guests-\d{4}-\d{2}-\d{2}\.csv"/);
    const text = file.body.toString('utf8');
    const line = text.split('\r\n').find((row) => row.includes('Галина'))!;
    expect(line).toContain(`"'=HYPERLINK(""x"")"`);
    expect(line).toContain("'+380671234567");
    expect(line).toContain('буде');
    expect(text).toContain('Церемонія: стіл');
    expect(text).not.toContain('соя');

    const marked = await download(f.client, '?format=csv&dietary=true');
    expect(marked.name).toContain('-sensitive-delete-after-');
    expect(marked.body.toString('utf8')).toContain('соя');
    const job = await t.db.exportJob.findFirstOrThrow({ where: { containsSensitive: true } });
    const hours = (job.expiresAt!.getTime() - job.createdAt.getTime()) / 3_600_000;
    expect(Math.round(hours)).toBe(24);
  });

  it('writes XLSX and keeps dietary data from those without the permission', async () => {
    const client = await helper(['guests', 'seating']);
    expect((await download(client, '?dietary=true')).status).toBe(403);
    const file = await download(client, '?format=xlsx&locale=en');
    expect(file.status).toBe(200);
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(file.body as unknown as ArrayBuffer);
    const sheet = book.worksheets[0]!;
    expect(sheet.name).toBe('Guests');
    expect(sheet.getRow(1).getCell(1).value).toBe('Household');
    expect(sheet.rowCount).toBeGreaterThan(1);
  });
});

describe('demo data', () => {
  const load = <T>(name: string) =>
    import(/* @vite-ignore */ `../../../../scripts/synthetic/${name}.ts`) as Promise<T>;

  it('has a change feed for the families that answered', async () => {
    const { writeSynthetic } = await load<{
      writeSynthetic(db: unknown, keyring: unknown): Promise<{ responded: boolean }[]>;
    }>('write');
    const households = await writeSynthetic(t.db, t.config.inviteKeyring);
    expect(await t.db.responseRevision.count({ where: { weddingId: 'syn-w1' } })).toBe(
      households.filter((h) => h.responded).length,
    );
  });

  it('can be written again after a wedding was made in the demo studio', async () => {
    const { writeSynthetic } = await load<{
      writeSynthetic(db: unknown, keyring: unknown): Promise<{ responded: boolean }[]>;
    }>('write');
    await writeSynthetic(t.db, t.config.inviteKeyring);
    const made = await t.db.wedding.create({
      data: {
        publicId: 'made-in-app',
        finderSlug: 'made-in-app-finder',
        partner1Name: 'Ada',
        partner2Name: 'Ivo',
        date: new Date('2027-08-01'),
        city: 'Lviv',
        timezone: 'Europe/Kyiv',
        currency: 'UAH',
        locales: ['uk'],
        defaultLocale: 'uk',
      },
    });
    await t.db.weddingStudioLink.create({ data: { weddingId: made.id, studioId: 'syn-studio' } });
    await writeSynthetic(t.db, t.config.inviteKeyring);
    expect(await t.db.wedding.count({ where: { id: made.id } })).toBe(1);
    expect(await t.db.weddingStudioLink.count({ where: { weddingId: made.id } })).toBe(0);
  });
});
