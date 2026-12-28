import { expect, type Page } from '@playwright/test';

const NOTICES = /^(Сповіщення|Powiadomienia|Notifications)$/;
const CLOSE = /^(Закрити|Zamknij|Close)$/;

/**
 * Closes the notices at the bottom of a phone screen with a finger, as a person does before
 * reaching what they cover. Radix holds a notice's timer while a mouse moves over it until the
 * pointer leaves; a click on a covered control moves the runner's mouse there and never leaves,
 * so the notice would stay. A tap ends with the pointer leaving.
 *
 * `shown` is the notice the caller's last step brings: it can appear only after the list was
 * read, cover the next step and stay under the mouse, so it is awaited first.
 */
export async function closeToasts(page: Page, shown?: string | RegExp) {
  const notices = page.getByRole('region', { name: NOTICES }).getByRole('listitem');
  if (shown) await expect(notices.filter({ hasText: shown })).not.toHaveCount(0);
  // Taps until none is left: a notice can close on its own before the tap, a tap can miss,
  // and another one can arrive meanwhile. The last error lists the texts of those that stayed.
  await expect(async () => {
    for (const notice of await notices.all()) {
      await notice
        .getByRole('button', { name: CLOSE })
        .tap({ timeout: 1_000 })
        .catch(() => undefined);
    }
    await expect(notices, 'notices left open').toHaveText([], { timeout: 1_000 });
  }).toPass({ timeout: 15_000 });
}
