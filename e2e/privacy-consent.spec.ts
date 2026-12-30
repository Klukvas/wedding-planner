import { COUPLE_DIETARY_CONSENT, GUEST_DIETARY_CONSENT } from '@wp/core/guests/consent-versions';
import errors from '../messages/uk/errors.json' with { type: 'json' };
import guests from '../messages/uk/guests.json' with { type: 'json' };
import rsvpPl from '../messages/pl/rsvp.json' with { type: 'json' };
import rsvp from '../messages/uk/rsvp.json' with { type: 'json' };
import { verifyEmail } from './support/account.js';
import { register } from './support/api.js';
import { subscribeStudio } from './support/billing.js';
import { wedding } from './support/day-plan.js';
import { email, kyivDate } from './support/env.js';
import {
  expectResponsiveWidths,
  expectTouchTarget,
  narrowPhone,
  openInvitation,
} from './support/privacy.js';
import { expect, test, type Client } from './support/test.js';

async function studioWedding({ page, context }: Client) {
  const address = email('organiser');
  const api = await register(context, { email: address, name: 'Ірина' });
  const studio = await api('POST', '/studios', { name: 'Майстерня', isVenue: false });
  await verifyEmail(page, address);
  await subscribeStudio(page, 'Start');
  const { id } = await api('POST', `/studios/${studio.id}/weddings`, {
    partner1Name: 'Олена',
    partner2Name: 'Тарас',
    city: 'Львів',
    date: kyivDate(150),
    defaultLocale: 'uk',
    locales: ['uk', 'en'],
    events: [{ kind: 'banquet', startTime: '17:00' }],
  });
  return { api, base: `/weddings/${id}` };
}

for (const studio of [false, true]) {
  test(`a guest ${studio ? 'with' : 'without'} a studio sees and records the right text`, async ({
    newDesktop,
    newPhone,
  }) => {
    const owner = await newDesktop();
    const { api, base } = studio ? await studioWedding(owner) : await wedding(owner, true);
    const { page } = await newPhone(narrowPhone);
    const { reply, guestId } = await openInvitation(page, api, base);
    await reply.click();
    await page.waitForURL('**/rsvp');
    const { dietary } = rsvp;
    await expect(page.getByRole('heading', { name: rsvp.title })).toBeVisible();
    await page.getByRole('button', { name: rsvp.allAttend }).click();
    await page.getByRole('button', { name: dietary.add }).click();
    const [shown, other] = studio
      ? [dietary.noteStudio, dietary.noteIndependent]
      : [dietary.noteIndependent, dietary.noteStudio];
    const consent = page.getByRole('checkbox', { name: dietary.consent });
    await expect(consent).toHaveAccessibleDescription(shown);
    await expect(page.getByText(other)).toHaveCount(0);
    const label = consent.locator('xpath=ancestor::label[1]');
    await expectTouchTarget(label);
    await expectResponsiveWidths(page);

    const field = page.getByRole('textbox', { name: 'Марта', exact: true });
    await expect(field).toBeVisible();
    await field.fill('Без меду');
    await label.click();
    await expect(consent).toBeChecked();
    await page.getByRole('button', { name: rsvp.submit }).click();
    await expect(page.getByRole('heading', { name: rsvp.thanks.title, exact: true })).toBeVisible();

    const report = await api('GET', `${base}/privacy/guests/${guestId}/export`);
    expect(report.dietary).toMatchObject({
      text: 'Без меду',
      consentSource: 'guest',
      consentLocale: 'uk',
      consentVersion: studio ? GUEST_DIETARY_CONSENT.studio : GUEST_DIETARY_CONSENT.independent,
    });
  });
}

test("the couple's form records its own text in the language of the screen", async ({
  newDesktop,
}) => {
  const owner = await newDesktop();
  const { api, app, base } = await wedding(owner, true);
  const { page } = owner;
  // The household reads its invitation in Polish; the couple reads this screen in Ukrainian.
  const family = await api('POST', `${base}/households`, {
    name: 'Родина',
    preferredLocale: 'pl',
    guests: [{ firstName: 'Марія' }],
  });
  expect(family.preferredLocale).toBe('pl');
  const { form } = guests;
  await page.goto(`${app}/guests?household=${family.id}`);
  const panel = page.getByRole('dialog');
  await panel.getByRole('button', { name: guests.actions.edit, exact: true }).click();
  await panel.getByText(form.more).first().click();
  const note = panel.getByRole('textbox', { name: form.dietary });
  await expect(note).toBeVisible();
  await note.fill('Без горіхів');
  const attest = panel.getByRole('checkbox', { name: form.attest });
  await attest.check();
  await panel.getByRole('button', { name: 'Зберегти', exact: true }).click();

  const path = `${base}/privacy/guests/${family.guests[0].id}/export`;
  await expect.poll(async () => (await api('GET', path)).dietary?.text).toBe('Без горіхів');
  expect((await api('GET', path)).dietary).toMatchObject({
    text: 'Без горіхів',
    consentSource: 'couple',
    consentLocale: 'uk',
    consentVersion: COUPLE_DIETARY_CONSENT,
  });
});

test('a language switch takes back the tick but keeps the typed note', async ({
  newDesktop,
  newPhone,
}) => {
  const owner = await newDesktop();
  const { api, base } = await wedding(owner, true);
  const { page } = await newPhone(narrowPhone);
  const { reply, guestId } = await openInvitation(page, api, base);
  await reply.click();
  await page.waitForURL('**/rsvp');
  await expect(page.getByRole('heading', { name: rsvp.title })).toBeVisible();
  await page.getByRole('button', { name: rsvp.dietary.add }).click();
  const field = page.getByRole('textbox', { name: 'Марта', exact: true });
  await expect(field).toBeVisible();
  await field.fill('Без меду');
  const consentUk = page.getByRole('checkbox', { name: rsvp.dietary.consent });
  await consentUk.locator('xpath=ancestor::label[1]').click();
  await expect(consentUk).toBeChecked();

  await page.getByRole('link', { name: /Polski/ }).click();
  await expect(page.locator('html')).toHaveAttribute('lang', 'pl');
  await expect(page.getByRole('heading', { name: rsvpPl.title })).toBeVisible();
  const consent = page.getByRole('checkbox', { name: rsvpPl.dietary.consent });
  await expect(consent).not.toBeChecked();
  await expect(consent).toHaveAccessibleDescription(rsvpPl.dietary.noteIndependent);
  await expect(field).toHaveValue('Без меду');
  await expect(page.getByText(rsvpPl.dietary.notSaved)).toBeVisible();

  await consent.locator('xpath=ancestor::label[1]').click();
  await expect(consent).toBeChecked();
  await expect(page.getByText(rsvpPl.dietary.notSaved)).toHaveCount(0);
  await page.getByRole('button', { name: rsvpPl.allAttend }).click();
  await page.getByRole('button', { name: rsvpPl.submit }).click();
  await expect(page.getByRole('heading', { name: rsvpPl.thanks.title, exact: true })).toBeVisible();

  const report = await api('GET', `${base}/privacy/guests/${guestId}/export`);
  expect(report.dietary).toMatchObject({
    text: 'Без меду',
    consentSource: 'guest',
    consentLocale: 'pl',
    consentVersion: GUEST_DIETARY_CONSENT.independent,
  });
});

test('a text version the server does not know is refused and nothing is stored', async ({
  newDesktop,
  newPhone,
}) => {
  const owner = await newDesktop();
  const { api, base } = await wedding(owner, true);
  const { page } = await newPhone(narrowPhone);
  const { reply } = await openInvitation(page, api, base);
  await reply.click();
  await page.waitForURL('**/rsvp');
  const publicId = new URL(page.url()).pathname.split('/')[2]!;
  const view = async () => (await page.request.get(`/api/v1/guest/${publicId}`)).json();
  const before = await view();

  await expect(page.getByRole('heading', { name: rsvp.title })).toBeVisible();
  await page.getByRole('button', { name: rsvp.allAttend }).click();
  await page.getByRole('button', { name: rsvp.dietary.add }).click();
  const field = page.getByRole('textbox', { name: 'Марта', exact: true });
  await expect(field).toBeVisible();
  await field.fill('Без меду');
  const consent = page.getByRole('checkbox', { name: rsvp.dietary.consent });
  await consent.locator('xpath=ancestor::label[1]').click();
  await expect(consent).toBeChecked();

  // A page drawn with a text the server has since dropped: the real API answers.
  const sent: string[] = [];
  await page.route(`**/api/v1/guest/${publicId}/rsvp`, async (route) => {
    if (route.request().method() !== 'PUT') return route.continue();
    const body = route.request().postDataJSON();
    for (const guest of body.guests) {
      if (guest.dietary) guest.dietary.consentVersion = 'guest-unlisted';
    }
    sent.push(JSON.stringify(body));
    await route.continue({ postData: JSON.stringify(body) });
  });
  await page.getByRole('button', { name: rsvp.submit }).click();
  await expect(page.getByText(errors.consent_text_changed)).toBeVisible();
  await expect(page.getByText(rsvp.kept)).toHaveCount(0);
  await expect(page.getByRole('heading', { name: rsvp.thanks.title, exact: true })).toHaveCount(0);
  expect(sent).toHaveLength(1);
  expect(sent[0]).toContain('"consentVersion":"guest-unlisted"');

  const after = await view();
  expect(after.householdVersion).toBe(before.householdVersion);
  expect(after.guests).toEqual(before.guests);
  expect(after.guests.every((guest: { hasDietary: boolean }) => !guest.hasDietary)).toBe(true);
});
