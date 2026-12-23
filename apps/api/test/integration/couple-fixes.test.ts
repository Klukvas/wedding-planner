import { importPreviewResultSchema } from '@wp/core/contracts/guests';
import type { HouseholdDto } from '@wp/core/contracts/guests';
import { householdHistorySchema } from '@wp/core/contracts/history';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addHousehold, couple, ok, upload, type Fixture } from './fixtures.js';
import { errorCode, startTestApp, type TestApp } from './harness.js';

let t: TestApp;
let f: Fixture;
beforeAll(async () => {
  t = await startTestApp();
  f = await couple(t, 'couple-fixes@example.test');
  await ok(
    f.client.request('PATCH', `${f.base}/settings`, { locales: ['uk'], defaultLocale: 'uk' }),
  );
});
afterAll(() => t.close());

const names = (...list: string[]) => list.map((firstName) => ({ firstName, lastName: 'Бойко' }));
const family = (guests: string[], extra: object = {}) =>
  addHousehold(f, { guests: names(...guests), eventIds: [f.events.ceremony], ...extra });
const history = async (id: string) =>
  householdHistorySchema
    .parse(await ok(f.client.get(`${f.base}/households/${id}/history`)))
    .entries.filter((e) => e.kind === 'regroup');

describe('household language', () => {
  it('refuses a language the wedding has not enabled', async () => {
    const created = await f.client.post(`${f.base}/households`, {
      guests: names('Ян'),
      eventIds: [],
      preferredLocale: 'pl',
    });
    expect([created.status, errorCode(created)]).toEqual([400, 'validation_failed']);

    const household = await family(['Іра']);
    const updated = await f.client.request('PATCH', `${f.base}/households/${household.id}`, {
      version: household.version,
      preferredLocale: 'pl',
    });
    expect([updated.status, errorCode(updated)]).toEqual([400, 'validation_failed']);
  });

  it('keeps a language that was disabled later when the household is saved as it is', async () => {
    const household = await family(['Оля']);
    await t.db.household.update({ where: { id: household.id }, data: { preferredLocale: 'en' } });
    await ok(
      f.client.request('PATCH', `${f.base}/households/${household.id}`, {
        version: household.version,
        preferredLocale: 'en',
        note: 'x',
      }),
    );
  });

  it('says in the import preview which languages are not enabled', async () => {
    const file = Buffer.from('Імʼя,Мова\nAnna,pl\nPiotr,pl\nOlha,uk\n');
    const reply = await upload(t, f.client, `${f.base}/guests/import/preview`, file);
    const preview = importPreviewResultSchema.parse(await ok(Promise.resolve(reply)));
    expect(preview.disabledLocales).toEqual([{ locale: 'pl', households: 2 }]);
  });
});

describe('split and merge', () => {
  it('renames an automatically named household and records both steps', async () => {
    const household = await family(['Марко', 'Ліна', 'Юрко']);
    expect(household.name).toBe('Марко, Ліна, Юрко');
    const { original, created } = await ok(
      f.client.post<{ original: HouseholdDto; created: HouseholdDto }>(
        `${f.base}/households/${household.id}/split`,
        { version: household.version, guestIds: [household.guests[2]!.id] },
      ),
    );
    expect(original.name).toBe('Марко, Ліна');
    expect(await history(original.id)).toMatchObject([
      { event: 'split', otherName: created.name, guests: 1 },
    ]);
    expect(await history(created.id)).toMatchObject([
      { event: 'splitFrom', otherName: original.name, guests: 1 },
    ]);

    await ok(
      f.client.post(`${f.base}/households/${original.id}/merge`, {
        sourceId: created.id,
        version: original.version,
        sourceVersion: created.version,
      }),
    );
    expect((await history(original.id))[0]).toMatchObject({
      event: 'merged',
      otherName: created.name,
      guests: 1,
    });
  });

  it('keeps a name the couple chose', async () => {
    const household = await family(['Петро', 'Зоя'], { name: 'Кузени' });
    const { original } = await ok(
      f.client.post<{ original: HouseholdDto }>(`${f.base}/households/${household.id}/split`, {
        version: household.version,
        guestIds: [household.guests[1]!.id],
      }),
    );
    expect(original.name).toBe('Кузени');
  });
});
