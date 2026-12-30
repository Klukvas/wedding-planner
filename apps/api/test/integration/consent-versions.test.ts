import { LOCALES } from '@wp/config/locales';
import type { GuestViewDto } from '@wp/core/contracts/rsvp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  addHousehold,
  couple,
  linkOf,
  ok,
  openLink,
  wizardInput,
  type Fixture,
} from './fixtures.js';
import { errorCode, startTestApp, type TestApp } from './harness.js';

let t: TestApp;
let f: Fixture;
beforeAll(async () => {
  t = await startTestApp();
  f = await couple(t, 'consent-versions@example.test', { ...wizardInput, locales: LOCALES });
});
afterAll(() => t.close());

let replies = 0;

async function family() {
  const household = await addHousehold(f, { guests: [{ firstName: 'Анна' }] });
  const guest = await openLink(t, await linkOf(f, household.id));
  const guestId = household.guests[0]!.id;
  const reply = async (dietary: object, locale = 'pl') => {
    const view = await guest.view();
    // A real answer rides along, so a refusal is seen to drop the whole reply.
    const responses = [{ eventId: view.events[0]!.id, status: 'attending', menuOptionId: null }];
    return guest.client.request<GuestViewDto>('PUT', `/guest/${guest.publicId}/rsvp`, {
      householdPublicId: view.householdPublicId,
      householdVersion: view.householdVersion,
      idempotencyKey: `consent-reply-${++replies}`,
      locale,
      guests: [{ guestId, responses, dietary: { consent: true, ...dietary } }],
    });
  };
  const save = (body: object) =>
    f.client.request('PUT', `${f.base}/guests/${guestId}/dietary`, {
      consentAttested: true,
      ...body,
    });
  const note = () => t.db.dietaryNote.findUnique({ where: { guestId } });
  const stored = async () => ({
    responses: await t.db.eventResponse.findMany({ where: { guestId }, orderBy: { id: 'asc' } }),
    submissions: await t.db.rsvpSubmission.count({ where: { householdId: household.id } }),
    version: (await t.db.household.findUniqueOrThrow({ where: { id: household.id } })).version,
  });
  return { guest, guestId, note, reply, save, stored };
}

describe('dietary consent versions', () => {
  it('stores the guest text that was shown, in the language of the reply', async () => {
    const { reply, note } = await family();
    await ok(reply({ text: 'горіхи', consentVersion: 'guest-2' }));
    expect(await note()).toMatchObject({
      text: 'горіхи',
      consentVersion: 'guest-2',
      consentLocale: 'pl',
      consentSource: 'guest',
    });
    // The studio state may have changed since the page was drawn: the record tells what was shown.
    await ok(reply({ text: 'мед', consentVersion: 'guest-studio-2' }, 'en'));
    expect(await note()).toMatchObject({ consentVersion: 'guest-studio-2', consentLocale: 'en' });
  });

  it('stores the couple text in the language the form sends', async () => {
    const { save, note } = await family();
    await ok(save({ text: 'соя', consent: { version: 'couple-2', locale: 'en' } }), 204);
    expect(await note()).toMatchObject({
      consentVersion: 'couple-2',
      consentLocale: 'en',
      consentSource: 'couple',
      consentByUserId: f.userId,
    });
  });

  it('records an older page as version 1 with the language used before', async () => {
    const { reply, save, note } = await family();
    await ok(reply({ text: 'горіхи' }));
    expect(await note()).toMatchObject({ consentVersion: '1', consentLocale: 'pl' });
    await ok(save({ text: 'мед' }), 204);
    expect(await note()).toMatchObject({
      consentVersion: '1',
      consentLocale: 'uk',
      consentSource: 'couple',
    });
  });

  it('refuses a text that is not current for that form and stores nothing', async () => {
    const { reply, save, note, stored } = await family();
    const before = await stored();
    for (const consentVersion of ['1', 'unknown', 'couple-2']) {
      expect(errorCode(await reply({ text: 'горіхи', consentVersion }))).toBe(
        'consent_text_changed',
      );
    }
    for (const version of ['1', 'unknown', 'guest-2']) {
      const refused = await save({ text: 'горіхи', consent: { version, locale: 'uk' } });
      expect(refused.status).toBe(409);
      expect(errorCode(refused)).toBe('consent_text_changed');
    }
    expect(await note()).toBeNull();
    expect(await stored()).toEqual(before);
    const badLocale = await save({
      text: 'горіхи',
      consent: { version: 'couple-2', locale: 'de' },
    });
    expect(badLocale.status).toBe(400);
    expect(errorCode(badLocale)).toBe('validation_failed');
    expect(await note()).toBeNull();
  });

  it('answers a refused text the same way whether or not it matches the stored note', async () => {
    const { reply, save, note } = await family();
    await ok(reply({ text: 'горіхи', consentVersion: 'guest-2' }));
    const stored = await note();
    for (const text of ['горіхи', 'інше']) {
      expect(errorCode(await reply({ text, consentVersion: 'unknown' }))).toBe(
        'consent_text_changed',
      );
      expect(errorCode(await save({ text, consent: { version: '1', locale: 'uk' } }))).toBe(
        'consent_text_changed',
      );
    }
    expect(await note()).toEqual(stored);
  });

  it('keeps the existing record when the same text is sent again', async () => {
    const { reply, save, note } = await family();
    await ok(reply({ text: 'горіхи' }));
    const stored = await note();
    await ok(reply({ text: 'горіхи', consentVersion: 'guest-studio-2' }, 'en'));
    await ok(save({ text: 'горіхи', consent: { version: 'couple-2', locale: 'en' } }), 204);
    expect(await note()).toEqual(stored);
  });
});

describe('studio in the guest view', () => {
  it('tells whether a studio team takes part, and nothing more', async () => {
    const { guest } = await family();
    expect((await guest.view()).studioConnected).toBe(false);

    const studio = await t.db.studio.create({ data: { name: 'Synthetic studio' } });
    const link = await t.db.weddingStudioLink.create({
      data: { weddingId: f.weddingId, studioId: studio.id },
    });
    const linked = await guest.view();
    expect(linked.studioConnected).toBe(true);
    const answer = JSON.stringify(linked);
    for (const secret of ['Synthetic studio', studio.id, link.id]) {
      expect(answer).not.toContain(secret);
    }

    await t.db.weddingStudioLink.update({
      where: { id: link.id },
      data: { unlinkedAt: new Date() },
    });
    expect((await guest.view()).studioConnected).toBe(false);
  });
});
