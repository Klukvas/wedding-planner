import type { Page } from '@playwright/test';
import uk from '../messages/uk/landing.json' with { type: 'json' };
import { register } from './support/api.js';
import { email, kyivDate, PASSWORD } from './support/env.js';
import { expect, test } from './support/test.js';

/**
 * The card "Створіть своє" at the end of the invitation row: typed names show on it at once,
 * survive the seam of the endless row, and arrive in the new wedding without ever being in an
 * address.
 */
const own = uk.templates.own;
const STORED = 'wp-draft:start-wedding';

const hydrated = (page: Page) =>
  expect(page.getByRole('button', { name: uk.templates.next })).toBeVisible();
const slider = (page: Page) => page.getByRole('list', { name: uk.templates.list });
const form = (page: Page) => page.getByRole('form', { name: own.form });
const stored = (page: Page) => page.evaluate((key) => sessionStorage.getItem(key), STORED);

async function openCard(page: Page) {
  await page.goto('/uk');
  await hydrated(page);
  await slider(page).scrollIntoViewIfNeeded();
  // The own card is the last one: one step back from the start.
  await page.getByRole('button', { name: uk.templates.prev }).click();
  await expect(form(page)).toBeInViewport();
}

test('typing on the card moves neither the row nor the cursor, and the seam keeps it', async ({
  newDesktop,
}) => {
  const { page } = await newDesktop();
  await openCard(page);
  const list = slider(page);
  await expect(list.locator('form')).toHaveCount(1);
  const first = form(page).getByLabel(own.first);
  await first.fill('Олена');
  const left = await list.evaluate((node) => node.scrollLeft);
  // Arrows inside a field are for its cursor.
  await first.press('ArrowLeft');
  await first.press('ArrowLeft');
  await first.press('Home');
  await page.waitForTimeout(400);
  expect(await list.evaluate((node) => node.scrollLeft)).toBe(left);
  await first.press('End');
  // Round once with the buttons: the field keeps its focus and value, the copies show the same.
  for (let i = 0; i < 9; i += 1) {
    await page.getByRole('button', { name: uk.templates.next }).click();
  }
  await first.focus();
  await page.keyboard.type('-Марія');
  await expect(first).toHaveValue('Олена-Марія');
  const copies = await list
    .locator('li[data-copy] input')
    .evaluateAll((inputs) => inputs.map((input) => (input as HTMLInputElement).value));
  expect(copies.filter((value) => value === 'Олена-Марія').length).toBeGreaterThan(0);
  // Only the real card can take the focus.
  await expect(list.locator('li[data-copy] form, li[data-copy] [name]')).toHaveCount(0);
  await expect(
    list.locator('[aria-hidden="true"]').filter({ hasText: 'Олена-Марія' }),
  ).not.toHaveCount(0);
});

test('the card leads through sign-up into a filled wizard, with no name in any address', async ({
  newDesktop,
}) => {
  const { page } = await newDesktop();
  const addresses: string[] = [];
  page.on('request', (request) => addresses.push(request.url()));
  await openCard(page);
  await form(page).getByLabel(own.first).fill('Олена');
  await form(page).getByLabel(own.second).fill('Тарас');
  await form(page).getByLabel(own.date).fill(kyivDate(200));
  await form(page).getByRole('button', { name: own.action }).click();
  await page.waitForURL(/\/register\?/);
  expect(new URL(page.url()).searchParams.get('new')).toBe('1');
  expect(new URL(page.url()).searchParams.get('role')).toBe('couple');
  await expect(page.getByRole('link', { name: 'Увійти' })).toHaveAttribute(
    'href',
    '/login?next=/app/new',
  );

  await page.getByLabel('Ваше ім’я').fill('Олена');
  await page.getByLabel('E-mail').fill(email('own-card'));
  await page.getByLabel('Пароль', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'Створити обліковий запис' }).click();
  await page.waitForURL(/\/app\/new$/);
  await expect(page.getByLabel('Місто')).toBeVisible();
  await page.getByRole('button', { name: 'Назад' }).click();
  await page.getByRole('button', { name: 'Назад' }).click();
  await expect(page.getByLabel('Перше ім’я')).toHaveValue('Олена');
  await expect(page.getByLabel('Друге ім’я')).toHaveValue('Тарас');
  expect(await stored(page)).toBeNull();
  for (const address of addresses) {
    expect(decodeURIComponent(address)).not.toMatch(/Олена|Тарас/);
  }
});

test('a signed-in couple goes from the card straight to creating', async ({ newDesktop }) => {
  const { context, page } = await newDesktop();
  await register(context, { email: email('own-card-in'), name: 'Олена' });
  await openCard(page);
  await form(page).getByLabel(own.first).fill('Олена');
  await form(page).getByRole('button', { name: own.action }).click();
  await page.waitForURL(/\/app\/new$/);
  await expect(page.getByLabel('Перше ім’я')).toHaveValue('Олена');
  expect(await stored(page)).toBeNull();
});

test('an empty card still leads to sign-up and stores nothing', async ({ newDesktop }) => {
  const { page } = await newDesktop();
  await openCard(page);
  await form(page).getByRole('button', { name: own.action }).click();
  await page.waitForURL(/\/register\?/);
  expect(await stored(page)).toBeNull();
});

test('without JavaScript the card is a plain way to sign up', async ({ newDesktop }) => {
  const { page } = await newDesktop({ javaScriptEnabled: false });
  await page.goto('/uk');
  await expect(slider(page).locator('li')).toHaveCount(9);
  await form(page).getByLabel(own.first).fill('Олена');
  await form(page).getByRole('button', { name: own.action }).click();
  await page.waitForURL(/\/register\?role=couple&new=1$/);
});
