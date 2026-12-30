import type { Locator, Page } from '@playwright/test';
import type { Locale } from '@wp/config/locales';
import type { LegalDocumentsDto } from '@wp/core/contracts/legal-documents';
import { INVITE_KINDS, type InviteKind, type InvitePreviewDto } from '@wp/core/contracts/team';
import en from '../messages/en/auth.json' with { type: 'json' };
import pl from '../messages/pl/auth.json' with { type: 'json' };
import plErrors from '../messages/pl/errors.json' with { type: 'json' };
import access from '../messages/uk/access.json' with { type: 'json' };
import uk from '../messages/uk/auth.json' with { type: 'json' };
import common from '../messages/uk/common.json' with { type: 'json' };
import ukErrors from '../messages/uk/errors.json' with { type: 'json' };
import { email, PASSWORD } from './support/env.js';
import {
  expectResponsiveWidths,
  expectTouchTarget,
  narrowPhone,
  replacePageProp,
} from './support/privacy.js';
import { choose, expect, test } from './support/test.js';

const invitePath = '/join/synthetic-registration-invitation';
const registerUrl = '**/api/v1/auth/register';

async function openInvite(page: Page, kind: InviteKind) {
  await page.route('**/api/v1/team-invites/preview', (route) =>
    route.fulfill({
      json: {
        kind,
        email: 'a***@example.test',
        inviterName: 'Robin',
        couple: 'Robin & Sam',
        studioName: 'Studio',
        sections: [],
        expiresAt: '2099-01-01T10:00:00Z',
      } satisfies InvitePreviewDto,
    }),
  );
  await page.goto(invitePath);
}

async function expectDisabledDocuments(page: Page, form: Locator) {
  const submit = form.getByRole('button', { name: uk.register.submit });
  await expect(submit).toBeEnabled();
  await expect(form.locator('a')).toHaveCount(0);
  await expect(form.getByRole('checkbox', { name: uk.register.acceptTerms })).toHaveCount(0);
  await expectResponsiveWidths(page, async () => {
    await expectTouchTarget(submit);
    // An empty wrapper would leave an extra grid gap after the password hint.
    const { gap, expected } = await form.evaluate((element) => {
      const password = element.querySelector('input[name=password]')!;
      const hint = document.getElementById(password.getAttribute('aria-describedby')!)!;
      const button = element.querySelector('button[type=submit]')!;
      return {
        gap: button.getBoundingClientRect().top - hint.getBoundingClientRect().bottom,
        expected: parseFloat(getComputedStyle(element).rowGap),
      };
    });
    expect(gap).toBeCloseTo(expected, 1);
  });
  return submit;
}

async function fillStudio(form: Locator, t: typeof uk, venue: boolean) {
  const organiser = form.getByRole('radio', { name: t.register.organiser });
  await expect(organiser).toBeEnabled();
  await choose(organiser);
  await form.getByLabel(t.register.studioName).fill('Studio');
  if (venue) await form.getByLabel(t.register.venue).check();
}

const edition = (locale: Locale) => ({
  termsUrl: `https://docs.test/${locale}/terms`,
  termsVersion: `terms-${locale}`,
  privacyUrl: `https://docs.test/${locale}/privacy`,
  privacyVersion: `privacy-${locale}`,
});
const enabled = {
  enabled: true,
  documents: { uk: edition('uk'), pl: edition('pl'), en: edition('en') },
} satisfies LegalDocumentsDto;

const smallPhone = { viewport: { width: 360, height: 640 } };

async function openRegistration(
  page: Page,
  invite: InviteKind | null,
  t: typeof uk,
  documents: () => LegalDocumentsDto | null,
) {
  await replacePageProp(
    page,
    invite ? invitePath : '/register',
    'documents',
    { enabled: false },
    documents,
  );
  if (invite) return openInvite(page, invite);
  // Client navigation mounts the enabled form without hydrating disabled markup.
  await page.goto('/login');
  await expect(page.getByRole('button', { name: t.login.submit })).toBeEnabled();
  await page.getByRole('link', { name: t.login.register, exact: true }).click();
}

async function fillAccount(form: Locator, t: typeof uk) {
  const address = email('account');
  await form.getByLabel(t.register.name, { exact: true }).fill('Alex');
  await form.getByLabel(t.email).fill(address);
  await form.getByLabel(t.password, { exact: true }).fill(PASSWORD);
  return address;
}

async function expectFocus(target: Locator) {
  await expect(target).toBeFocused();
  await expect(target).toBeInViewport({ ratio: 0.99 });
}

const direct = ['couple', 'organiser', 'venue'] as const;
const entries = [
  ...direct.map((role) => ({ role, invite: null })),
  ...INVITE_KINDS.map((invite) => ({ role: null, invite })),
];

for (const { role, invite } of entries) {
  const entry = role ?? invite + ' invitation';
  const studio = role === 'organiser' || role === 'venue';

  test(`registration skips disabled documents and sends no acceptance via ${entry}`, async ({
    newPhone,
  }) => {
    const { page } = await newPhone(narrowPhone);
    if (invite) await openInvite(page, invite);
    else await page.goto('/register');
    const form = page.locator('form');
    if (studio) await fillStudio(form, uk, role === 'venue');
    const submit = await expectDisabledDocuments(page, form);
    await fillAccount(form, uk);
    const registered = page.waitForResponse(registerUrl);
    await submit.click();
    const response = await registered;
    expect(response.ok()).toBe(true);
    expect(response.request().postDataJSON()).not.toHaveProperty('acceptance');
    if (invite) {
      await expect(page.getByRole('button', { name: access.join.verified })).toBeVisible();
    } else if (studio) {
      await expect(page).toHaveURL(/\/studio\/weddings/);
    } else {
      await expect(page.getByRole('link', { name: 'Створити весілля' })).toBeVisible();
    }
  });

  test(`registration sends the documents checked by the user via ${entry}`, async ({
    newPhone,
  }) => {
    const locale = role === 'venue' ? 'en' : invite ? 'uk' : 'pl';
    const t = { uk, pl, en }[locale];
    const { page } = await newPhone({ ...smallPhone, locale });
    const submissions: unknown[] = [];
    const studioRequests: unknown[] = [];
    await page.route(registerUrl, (route) => {
      expect(route.request().method()).toBe('POST');
      submissions.push(route.request().postDataJSON());
      return route.fulfill(
        studio
          ? { status: 201, json: {} }
          : { status: 409, json: { error: { code: 'email_taken' } } },
      );
    });
    await openRegistration(page, invite, t, () => enabled);
    const form = page.locator('form');
    if (studio) {
      await fillStudio(form, t, role === 'venue');
      await page.route('**/api/v1/billing/prices', (route) =>
        route.fulfill({ json: { salesEnabled: true } }),
      );
      await page.route('**/api/v1/studios', (route) => {
        studioRequests.push(route.request().postDataJSON());
        return route.fulfill({ status: 503, json: { error: { code: 'internal_error' } } });
      });
    }
    const { termsUrl, privacyUrl, termsVersion, privacyVersion } = enabled.documents[locale];
    const termsLink = form.getByRole('link', { name: t.register.terms, exact: true });
    const privacyLink = form.getByRole('link', { name: t.register.privacy, exact: true });
    await expect(termsLink).toHaveAttribute('href', termsUrl);
    await expect(privacyLink).toHaveAttribute('href', privacyUrl);
    const terms = form.getByRole('checkbox', { name: t.register.acceptTerms });
    const label = terms.locator('xpath=ancestor::label[1]');
    const submit = form.getByRole('button', { name: t.register.submit });
    await expect(terms).not.toBeChecked();
    await expectResponsiveWidths(page, async () => {
      for (const control of [termsLink, privacyLink, label, submit])
        await expectTouchTarget(control);
    });
    const address = await fillAccount(form, t);
    await submit.click();
    await expect(form.getByText(t.errors.termsRequired)).toBeVisible();
    await expect(terms).toBeFocused();
    expect(submissions).toHaveLength(0);
    await label.click();
    await expect(terms).toBeChecked();
    await submit.click();
    const alert = form.getByRole('alert');
    await expectFocus(alert);
    expect(submissions).toEqual([
      {
        name: 'Alex',
        email: address,
        password: PASSWORD,
        locale,
        acceptance: { locale, termsVersion, privacyVersion },
      },
    ]);
    if (studio) {
      const payload = { name: 'Studio', isVenue: role === 'venue' };
      expect(studioRequests).toEqual([payload]);
      await expect(form.getByRole('alert')).toContainText(t.register.studioFailed);
      await expect(terms).toHaveCount(0);
      await form.getByLabel(t.password, { exact: true }).clear();
      await submit.click();
      await expect.poll(() => studioRequests).toEqual([payload, payload]);
      await expect(submit).toBeEnabled();
      expect(submissions).toHaveLength(1);
      expect(studioRequests).toHaveLength(2);
    } else {
      await expect(alert).toContainText(invite ? ukErrors.email_taken : plErrors.email_taken);
      await page.setViewportSize({ width: 320, height: 568 });
      await submit.click();
      await expect.poll(() => submissions.length).toBe(2);
      await expectFocus(alert);
      expect(submissions[1]).toEqual(submissions[0]);
    }
  });
}

const updated = {
  termsUrl: 'https://docs.test/uk/terms-new',
  termsVersion: 'terms-uk-new',
  privacyUrl: 'https://docs.test/uk/privacy-new',
  privacyVersion: 'privacy-uk-new',
};
const refreshed = { ...enabled, documents: { ...enabled.documents, uk: updated } };

for (const invite of [null, 'couple'] as const) {
  const entry = invite ? 'invited' : 'direct';
  test(`${entry} registration shows the whole first invalid field on a narrow phone`, async ({
    newPhone,
  }) => {
    const { page } = await newPhone({ viewport: { width: 320, height: 568 } });
    await openRegistration(page, invite, uk, () => enabled);
    const form = page.locator('form');
    await form.getByRole('button', { name: uk.register.submit }).tap();
    await expectFocus(form.getByLabel(uk.register.name, { exact: true }));
    await expect(form.getByText(uk.register.name, { exact: true })).toBeInViewport({ ratio: 0.99 });
    await expect(form.getByText(uk.errors.nameRequired)).toBeInViewport({ ratio: 0.99 });
  });

  for (const reason of ['documents_changed', 'unavailable'] as const) {
    test(`${entry} registration recovers by keyboard after ${reason}`, async ({ newPhone }) => {
      const { page } = await newPhone(smallPhone);
      let documents: LegalDocumentsDto | null = reason === 'unavailable' ? null : enabled;
      await openRegistration(page, invite, uk, () => documents);
      const form = page.locator('form');
      const submit = form.getByRole('button', { name: uk.register.submit });
      const terms = form.getByRole('checkbox', { name: uk.register.acceptTerms });
      const first = form.getByRole('link', { name: uk.register.terms });
      const policy = form.getByRole('link', { name: uk.register.privacy });
      const alert = form.getByRole('alert');
      const address = await fillAccount(form, uk);
      if (reason === 'unavailable') {
        await expect(alert).toContainText(uk.register.documentsUnavailable);
        await expect(submit).toBeDisabled();
        documents = refreshed;
        await form.getByRole('button', { name: common.retry }).click();
      } else {
        await expect(first).toHaveAttribute('href', enabled.documents.uk.termsUrl);
        await terms.locator('xpath=ancestor::label[1]').click();
        await expect(terms).toBeChecked();
        await page.route(registerUrl, (route) => {
          if (documents === refreshed) return route.continue();
          documents = refreshed;
          return route.fulfill({ status: 409, json: { error: { code: reason } } });
        });
        const refused = page.waitForRequest(registerUrl);
        await submit.click();
        expect((await refused).postDataJSON().acceptance).toEqual({
          locale: 'uk',
          termsVersion: enabled.documents.uk.termsVersion,
          privacyVersion: enabled.documents.uk.privacyVersion,
        });
        await expect(alert).toContainText(uk.register.documentsChanged);
        await expectFocus(alert);
        await page.keyboard.press('Tab');
      }

      await expect(first).toHaveAttribute('href', updated.termsUrl);
      await expect(policy).toHaveAttribute('href', updated.privacyUrl);
      await expect(terms).not.toBeChecked();
      await expectFocus(first);
      await page.keyboard.press('Tab');
      await expectFocus(policy);
      await page.keyboard.press('Tab');
      await expectFocus(terms);
      await page.keyboard.press('Space');
      await expect(terms).toBeChecked();
      await page.keyboard.press('Tab');
      await expectFocus(submit);
      const registered = page.waitForResponse(registerUrl);
      await page.keyboard.press('Enter');
      const response = await registered;
      expect(response.ok()).toBe(true);
      expect(response.request().postDataJSON()).toMatchObject({
        email: address,
        acceptance: {
          locale: 'uk',
          termsVersion: updated.termsVersion,
          privacyVersion: updated.privacyVersion,
        },
      });
      if (invite) {
        await expect(page.getByRole('button', { name: access.join.verified })).toBeVisible();
      } else {
        await expect(page.getByRole('link', { name: 'Створити весілля' })).toBeVisible();
      }
    });
  }
}
