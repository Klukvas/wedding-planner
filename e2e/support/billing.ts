import type { Page } from '@playwright/test';
import { expect } from './test.js';

/** The local stand-in for the provider's payment page. */
async function payOnTestCheckout(page: Page) {
  await page.waitForURL(/\/app\/checkout\//);
  // Within the page itself: while it streams in, its text also waits in a hidden copy outside.
  await expect(
    page.getByRole('main').getByText('Тестова оплата. Гроші не списуються.'),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Сплачено, підтвердження одразу' }).click();
}

/** Starts on the wedding's plan page and ends there, paid. */
export async function buyCoupleFull(page: Page) {
  await page.getByRole('button', { name: /^Сплатити / }).click();
  await payOnTestCheckout(page);
  await expect(page.getByText('Оплату отримано. Повний тариф увімкнено.')).toBeVisible();
}

export async function subscribeStudio(page: Page, plan: 'Start' | 'Pro' | 'Brand') {
  await page.goto('/studio/billing');
  await page.getByRole('button', { name: `Оформити ${plan}` }).click();
  await payOnTestCheckout(page);
  await expect(page.getByText(`Оплату отримано. Тариф ${plan} увімкнено.`)).toBeVisible();
}
