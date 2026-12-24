import type { Page } from '@playwright/test';
import { register } from './support/api.js';
import { email, kyivDate } from './support/env.js';
import { buyCoupleFull } from './support/billing.js';
import { expect, test, type Client } from './support/test.js';

/**
 * Safari puts old values back into a page it loads anew on Back. What the screen then says must
 * be what the next request says. Meaningful in WebKit only: Chromium restores nothing here.
 */
const leaveAndComeBack = async (page: Page) => {
  // Without the app's own copy of unsaved text, which it rightly puts back itself.
  await page.evaluate(() => {
    Storage.prototype.setItem = () => {};
    sessionStorage.clear();
  });
  await page.goto('/uk/pricing');
  await page.goBack();
  // React has taken the page over.
  await expect(page.locator('main fieldset').first()).toBeVisible();
  await expect(page.locator('fieldset[data-wait]')).toHaveCount(0);
};

async function wedding({ context }: Client) {
  const api = await register(context, { email: email('back'), name: 'Олена' });
  const { id } = await api('POST', '/weddings', {
    partner1Name: 'Олена',
    partner2Name: 'Тарас',
    date: kyivDate(150),
    city: 'Львів',
    locales: ['uk', 'pl', 'en'],
    defaultLocale: 'uk',
    events: [{ kind: 'banquet', startTime: '17:00' }],
  });
  return { api, id: id as string };
}

test('the print page asks for what it shows after Back', async ({ newPhone }) => {
  const couple = await newPhone();
  const { page } = couple;
  const { api, id } = await wedding(couple);
  const { events } = await api('GET', `/weddings/${id}/events`);
  const floor = `/weddings/${id}/events/${events[0].id}/floor`;
  await api('PUT', floor, { widthCm: 1600, heightCm: 1000, gridCm: 20 });
  await api('POST', `${floor}/elements`, { type: 'round', x: 800, y: 500, tableLabel: '1' });
  await page.goto(`/app/w/${id}/billing`);
  await buyCoupleFull(page);

  await page.goto(`/app/w/${id}/print`);
  const a4 = page.getByRole('radio', { name: 'A4' });
  const names = page.getByRole('checkbox', { name: /^Імена/ });
  const allergies = page.getByRole('checkbox', { name: /^Алергії та дієти/ });
  await a4.locator('xpath=..').click();
  await names.click();
  await allergies.click();
  await expect(a4).toBeChecked();

  await leaveAndComeBack(page);

  const shown = {
    paper: (await a4.isChecked()) ? 'a4' : 'a3',
    names: await names.isChecked(),
    dietary: await allergies.isChecked(),
  };
  const request = page.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith('/exports'));
  await page
    .getByRole('button', { name: /^Створити/ })
    .first()
    .click();
  expect((await request).postDataJSON()).toMatchObject(shown);
});

test('the wedding settings show what is stored after Back', async ({ newPhone }) => {
  const couple = await newPhone();
  const { page } = couple;
  const { id } = await wedding(couple);

  await page.goto(`/app/w/${id}/settings/wedding`);
  const city = page.getByRole('textbox', { name: 'Місто' });
  const polish = page.getByRole('checkbox', { name: 'Polski' });
  const english = page.getByRole('radio', { name: 'English' });
  const ukrainian = page.getByRole('radio', { name: 'Українська' });
  await city.fill('Київ');
  await polish.click();
  await english.click();
  await expect(english).toBeChecked();

  await leaveAndComeBack(page);

  await expect(city).toHaveValue('Львів');
  await expect(polish).toBeChecked();
  await expect(ukrainian).toBeChecked();
  await expect(english).not.toBeChecked();
});
