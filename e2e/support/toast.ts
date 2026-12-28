import { expect, type Page } from '@playwright/test';

const NOTICES = /^(Сповіщення|Powiadomienia|Notifications)$/;
const CLOSE = /^(Закрити|Zamknij|Close)$/;

/**
 * Closes the notices at the bottom of a phone screen with a finger, as a person does before
 * reaching what they cover. Radix holds a notice's timer while a mouse moves over it until the
 * pointer leaves; a click on a covered control moves the runner's mouse there and never leaves,
 * so the notice would stay. A tap ends with the pointer leaving.
 */
export async function closeToasts(page: Page) {
  const notices = page.getByRole('region', { name: NOTICES }).getByRole('listitem');
  for (const notice of await notices.all()) {
    // A notice may close on its own between the count and the tap.
    await notice
      .getByRole('button', { name: CLOSE })
      .tap({ timeout: 2_000 })
      .catch(() => undefined);
  }
  await expect(notices).toHaveCount(0);
}
