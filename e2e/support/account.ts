import type { Page } from '@playwright/test';
import { PASSWORD } from './env.js';
import { mailedLink } from './mail.js';
import { expect } from './test.js';

export async function verifyEmail(page: Page, address: string) {
  await page.goto(await mailedLink(address, /\/verify\?/));
  await expect(page.getByRole('heading', { name: 'E-mail підтверджено' })).toBeVisible();
}

/** Accepts the invitation mailed to a person who has no account yet. */
export async function acceptInvitation(page: Page, person: { email: string; name: string }) {
  await page.goto(await mailedLink(person.email, /\/join\//));
  await page.getByRole('textbox', { name: 'Ваше ім’я' }).fill(person.name);
  await page.getByRole('textbox', { name: 'E-mail' }).fill(person.email);
  await page.getByLabel('Пароль', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'Створити обліковий запис' }).click();
  await expect(page.getByRole('button', { name: 'Підтверджено, продовжити' })).toBeVisible();
  // The verification link opens in another tab, as from a mail app.
  const tab = await page.context().newPage();
  await verifyEmail(tab, person.email);
  await tab.close();
  await page.getByRole('button', { name: 'Підтверджено, продовжити' }).click();
  await page.getByRole('button', { name: 'Прийняти запрошення' }).click();
  await page.waitForURL(/\/app\/w\/[^/]+\/overview/);
}
