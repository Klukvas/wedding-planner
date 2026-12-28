import {
  importPreviewResultSchema,
  importResultSchema,
  guestListSchema,
  type ImportPreviewDto,
} from '@wp/core/contracts/guests';
import ExcelJS from 'exceljs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { couple, ok, upload, type Fixture } from './fixtures.js';
import { errorCode, startTestApp, type TestApp } from './harness.js';

let t: TestApp;
let f: Fixture;
beforeAll(async () => {
  t = await startTestApp();
  f = await couple(t, 'import@example.test');
});
afterAll(() => t.close());

/** The same list the seed script writes to var/synthetic/guests-150.csv. */
async function syntheticCsv(): Promise<string> {
  // Loaded by a computed path: the scripts are outside this project's compile root.
  const load = <T>(name: string) =>
    import(/* @vite-ignore */ `../../../../scripts/synthetic/${name}.ts`) as Promise<T>;
  const { guestsCsv } = await load<{ guestsCsv(households: unknown): string }>('csv');
  const { buildHouseholds } = await load<{
    buildHouseholds(random: unknown, prefix: string, total: number): unknown;
  }>('guests');
  const { createRandom } = await load<{ createRandom(seed: number): unknown }>('random');
  return guestsCsv(buildHouseholds(createRandom(42), 'csv', 150));
}

const preview = async (bytes: Uint8Array, target = f): Promise<ImportPreviewDto> => {
  const reply = await upload(t, target.client, `${target.base}/guests/import/preview`, bytes);
  expect([reply.status, reply.status === 200 ? null : reply.body]).toEqual([200, null]);
  return importPreviewResultSchema.parse(reply.body);
};

const commit = async (importId: string, extra: object = {}, target = f) =>
  importResultSchema.parse(
    await ok(target.client.post(`${target.base}/guests/import/commit`, { importId, ...extra })),
  );

const guestCount = () => t.db.guest.count({ where: { weddingId: f.weddingId, deletedAt: null } });

describe('the 150-guest CSV', () => {
  it('previews without writing, commits once and ignores a repeat', async () => {
    const shown = await preview(Buffer.from(await syntheticCsv()));
    expect(shown).toMatchObject({ source: 'csv', encoding: 'utf-8', hasHeader: true });
    expect(shown.mapping).toEqual({
      household: 0,
      firstName: 1,
      lastName: 2,
      ageGroup: 3,
      side: 4,
      group: 5,
      tags: 6,
      phone: 7,
      email: 8,
    });
    expect(shown.summary).toMatchObject({ guests: 150, skippedRows: 0, existingDuplicates: 0 });
    expect(shown.issues).toEqual([]);
    expect(shown.households.filter((h) => h.phoneE164)).not.toHaveLength(0);
    expect(await guestCount()).toBe(0);

    const results = await Promise.all([commit(shown.importId), commit(shown.importId)]);
    expect(results.map((r) => r.repeated).sort()).toEqual([false, true]);
    expect(results[0]).toMatchObject({ guests: 150, households: shown.summary.households });
    expect(await guestCount()).toBe(150);
    expect((await commit(shown.importId)).repeated).toBe(true);
    expect(await guestCount()).toBe(150);

    const listed = guestListSchema.parse(await ok(f.client.get(`${f.base}/guests`)));
    expect(listed.counters.map((c) => c.invited)).toEqual([150, 150, 150]);
    expect(listed.groups.length).toBeGreaterThan(3);

    const again = await preview(Buffer.from(await syntheticCsv()));
    expect(again.summary.existingDuplicates).toBe(150);
    expect(await commit(again.importId)).toMatchObject({ guests: 0, skipped: 150 });
  });
});

describe('other sources', () => {
  it('reads Windows code pages and a new column mapping', async () => {
    // "Imię;Nazwisko\nZażółć;Wójcik" in windows-1250.
    const polish = Buffer.from('496d69ea3b4e617a7769736b6f0a5a61bff3b3e63b57f36a63696b0a', 'hex');
    const pl = await preview(polish);
    expect(pl.encoding).toBe('windows-1250');
    expect(pl.households[0]!.guests[0]).toMatchObject({
      firstName: 'Zażółć',
      lastName: 'Wójcik',
    });
    // "Ім'я;Прізвище\nГанна;Бойко" in windows-1251.
    const cyrillic = Buffer.from('b2ec27ff3bcff0b3e7e2e8f9e50ac3e0edede03bc1eee9eaee0a', 'hex');
    const uk = await preview(cyrillic);
    expect(uk.encoding).toBe('windows-1251');
    expect(uk.households[0]!.guests[0]).toMatchObject({ firstName: 'Ганна', lastName: 'Бойко' });

    const swapped = importPreviewResultSchema.parse(
      await ok(
        f.client.post(`${f.base}/guests/import/preview`, {
          importId: uk.importId,
          mapping: { firstName: 1, lastName: 0 },
        }),
      ),
    );
    expect(swapped.households[0]!.guests[0]).toMatchObject({
      firstName: 'Бойко',
      lastName: 'Ганна',
    });
  });

  it('reads XLSX', async () => {
    const book = new ExcelJS.Workbook();
    const sheet = book.addWorksheet('Goście');
    sheet.addRow(['Rodzina', 'Imię', 'Nazwisko', 'Telefon', 'Osoba towarzysząca']);
    sheet.addRow(['Nowakowie', 'Jan', 'Nowak', 48600123456, 'tak']);
    sheet.addRow(['Nowakowie', 'Ewa', 'Nowak']);
    const shown = await preview(new Uint8Array(await book.xlsx.writeBuffer()));
    expect(shown).toMatchObject({ source: 'xlsx', summary: { households: 1, guests: 2 } });
    expect(shown.households[0]).toMatchObject({ phoneE164: '+48600123456', plusOnes: 1 });
    expect((await commit(shown.importId, { eventIds: [f.events.banquet] })).guests).toBe(2);
    const household = await t.db.household.findFirstOrThrow({
      where: { weddingId: f.weddingId, name: 'Nowakowie' },
      include: { eventInvites: true },
    });
    expect(household.plusOnesAllowed).toBe(1);
    expect(household.eventInvites).toHaveLength(1);
    const { id: guestId } = await t.db.guest.findFirstOrThrow({
      where: { householdId: household.id, firstName: 'Jan' },
    });
    const { id } = await ok(
      f.client.post<{ id: string }>(`${f.base}/timeline/contacts`, {
        requestId: crypto.randomUUID(),
        source: 'guest',
        name: 'Jan Nowak',
        phoneE164: household.phoneE164,
        role: 'other',
        guestId,
      }),
      201,
    );
    await ok(
      f.client.request('DELETE', `${f.base}/guests/${guestId}?confirm=true&confirmedDayContacts=1`),
      204,
    );
    expect(await t.db.dayContact.count({ where: { id } })).toBe(0);
    expect(await t.db.deletionRequest.count({ where: { dayContactId: id } })).toBe(1);
  });

  it('reads a pasted list', async () => {
    const shown = importPreviewResultSchema.parse(
      await ok(
        f.client.post(`${f.base}/guests/import/preview`, {
          text: 'Уляна Шпак, Хома Шпак (дитина) +1',
        }),
      ),
    );
    expect(shown.summary).toMatchObject({ households: 1, guests: 2, plusOnes: 1 });
    expect((await commit(shown.importId)).guests).toBe(2);
  });

  it('refuses binaries, oversized files, unknown imports and foreign ones', async () => {
    const url = `${f.base}/guests/import/preview`;
    const binary = await upload(t, f.client, url, Uint8Array.of(0xd0, 0xcf, 0x11, 0xe0, 1));
    expect([binary.status, errorCode(binary)]).toEqual([415, 'unsupported_file']);
    const huge = await upload(t, f.client, url, new Uint8Array(11 * 1024 * 1024));
    expect([huge.status, errorCode(huge)]).toEqual([413, 'payload_too_large']);
    const long = await upload(t, f.client, url, Buffer.from('a\n'.repeat(2500)));
    expect(errorCode(long)).toBe('payload_too_large');

    const unknown = await f.client.post(`${f.base}/guests/import/commit`, {
      importId: '00000000-0000-4000-8000-000000000000',
    });
    expect(errorCode(unknown)).toBe('not_found');
    const mine = await preview(Buffer.from('name\nЯрема\n'));
    const other = await couple(t, 'import-other@example.test');
    const stolen = await other.client.post(`${other.base}/guests/import/commit`, {
      importId: mine.importId,
    });
    expect(errorCode(stolen)).toBe('not_found');
  });
});
