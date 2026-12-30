import type { Locator } from '@playwright/test';
import invitation from '../messages/uk/invitation.json' with { type: 'json' };
import rsvp from '../messages/uk/rsvp.json' with { type: 'json' };
import { wedding } from './support/day-plan.js';
import { kyivDate } from './support/env.js';
import {
  expectResponsiveWidths,
  narrowPhone,
  openInvitation,
  replacePageProp,
} from './support/privacy.js';
import { expect, test } from './support/test.js';

async function expectNotice(scope: Locator) {
  await expect(scope.getByText(invitation.guestDataSource, { exact: true })).toBeVisible();
  await expect(scope.getByText(invitation.privacyPolicy)).toHaveCount(0);
}

test('only a personal invitation and its reply explain who could have entered guest data', async ({
  newDesktop,
  newPhone,
}) => {
  const { api, base } = await wedding(await newDesktop(), true);
  const { page } = await newPhone(narrowPhone);
  const { reply } = await openInvitation(page, api, base);
  const path = new URL(page.url()).pathname;
  await expectNotice(page.getByRole('main'));
  await expectResponsiveWidths(page);

  await reply.click();
  await page.waitForURL('**/rsvp');
  await expect(page.getByRole('heading', { name: rsvp.title })).toBeVisible();
  await expectNotice(page.getByRole('main'));
  await expectResponsiveWidths(page);

  await page.getByRole('button', { name: rsvp.allAttend }).click();
  const saved = page.waitForResponse(
    (response) => response.url().endsWith('/rsvp') && response.request().method() === 'PUT',
  );
  await page.getByRole('button', { name: rsvp.submit }).click();
  expect((await saved).ok()).toBe(true);
  await expect(page.getByRole('heading', { name: rsvp.thanks.title, exact: true })).toBeVisible();
  await expectNotice(page.getByRole('main'));
  await expectResponsiveWidths(page);

  await api('PATCH', `${base}/settings`, { rsvpDeadline: kyivDate(-7) });
  await page.goto(path);
  await expect(page.getByRole('heading', { name: invitation.reply.closedTitle })).toBeVisible();
  await expectNotice(page.getByRole('main'));
  await expectResponsiveWidths(page);

  const anonymous = await newPhone(narrowPhone);
  await anonymous.page.goto(path);
  await expect(anonymous.page.getByText(invitation.neutral.body)).toBeVisible();
  await expect(anonymous.page.getByText(invitation.guestDataSource)).toHaveCount(0);
  await expect(anonymous.page.getByText(invitation.privacyPolicy)).toHaveCount(0);
});

test('both editor previews include the guest data notice', async ({ newDesktop }) => {
  const owner = await newDesktop();
  const { app } = await wedding(owner, true);
  const { page } = owner;
  await page.goto(`${app}/invitation`);
  await expectNotice(page.getByRole('region', { name: 'Попередній перегляд запрошення' }));
  await page.getByRole('button', { name: 'Як бачить гість' }).click();
  const preview = page.getByRole('dialog');
  await preview.getByRole('button', { name: invitation.envelope.skip }).click();
  await expectNotice(preview);
});

test('the live editor renders the supplied policy on light and dark invitations', async ({
  newDesktop,
}) => {
  const owner = await newDesktop();
  const { app } = await wedding(owner, true);
  const { page } = owner;
  const editor = `${app}/invitation`;
  const policyUrl = 'https://docs.test/uk/privacy';
  // Only the live editor receives the URL as a client prop. The full pages render it on the server.
  await replacePageProp(page, editor, 'policyUrl', '$undefined', () => policyUrl);
  await page.goto(`${editor}/preview`);
  await expect(page.locator('dialog:modal')).toBeVisible();
  await page.keyboard.press('Escape');

  for (const key of ['olive', 'evening'] as const) {
    await page.getByText(invitation.templates[key], { exact: true }).click();
    const link = page
      .locator(`[data-preview-screen] [data-template="${key}"] [inert] a`)
      .filter({ hasText: invitation.privacyPolicy });
    await expect(link).toHaveAttribute('href', policyUrl);
    await expect(link).toBeVisible();
    // The editor scales its fixed-size, inert screen. Read the layout before that transform.
    const size = await link.evaluate((a: HTMLAnchorElement) =>
      Math.min(a.offsetWidth, a.offsetHeight),
    );
    expect(size).toBeGreaterThanOrEqual(44);
  }
});
