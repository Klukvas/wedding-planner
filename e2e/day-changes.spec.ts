import { randomUUID } from 'node:crypto';
import { buyCoupleFull } from './support/billing.js';
import { planRead, refocusPlan, wedding } from './support/day-plan.js';
import { expect, test, type Client } from './support/test.js';

async function paid(couple: Client) {
  const scene = await wedding(couple, true);
  await couple.page.goto(scene.app + '/billing');
  await buyCoupleFull(couple.page);
  const { id } = await scene.api('POST', scene.contacts, {
    requestId: randomUUID(),
    source: 'manual',
    role: 'host',
    name: 'Ola',
    phone: '+380670013945',
  });
  return { ...scene, contactId: id };
}

test('switching recipients resets blocks and people before preview and publication', async ({
  newPhone,
}) => {
  const couple = await newPhone();
  const { page } = couple;
  const { app, contactId, base } = await paid(couple);
  await page.goto(app + '/timeline');
  await page.getByRole('button', { name: 'Нове посилання' }).click();
  const dialog = page.getByRole('dialog');
  const role = dialog.getByLabel('Для кого', { exact: true });
  const pick = dialog.getByRole('checkbox', { name: /Ola/ });
  const block = (name: string) => dialog.getByRole('checkbox', { name, exact: true });
  const review = dialog.getByRole('button', { name: 'Переглянути' });
  const shares = base + '/timeline/shares';
  for (const [value, label, withContacts] of [
    ['venue', 'Локація', true],
    ['photographer', 'Фотограф', true],
    ['other', 'Інша роль', false],
    ['host', 'Ведучий', true],
  ] as const) {
    await block('Контакти').check();
    await pick.check();
    await block('Адреси з мапою').uncheck();
    await block('Розклад').uncheck();
    await role.selectOption(value);
    await expect(block('Адреси з мапою')).toBeChecked();
    await expect(block('Розклад')).toBeChecked();
    await expect(block('Контакти')).toBeChecked({ checked: withContacts });
    if (withContacts) {
      await expect(pick).not.toBeChecked();
      await expect(review).toBeDisabled();
      await pick.check();
    } else await expect(pick).toHaveCount(0);
    const draft = {
      role: value,
      label,
      eventId: null,
      blocks: withContacts ? ['timeline', 'addresses', 'contacts'] : ['timeline', 'addresses'],
      contactIds: withContacts ? [contactId] : [],
    };
    const preview = page.waitForResponse(
      (response) => response.url().endsWith(shares + '/preview') && response.ok(),
    );
    await review.click();
    const response = await preview;
    expect(response.request().postDataJSON()).toEqual(draft);
    const { fingerprint } = await response.json();
    if (value !== 'host') {
      await dialog.getByRole('button', { name: 'Назад' }).click();
      continue;
    }
    const posted = page.waitForRequest(
      (req) => req.url().endsWith(shares) && req.method() === 'POST',
    );
    await dialog.getByRole('button', { name: 'Створити посилання' }).click();
    expect((await posted).postDataJSON()).toEqual({
      ...draft,
      fingerprint,
      requestId: expect.any(String),
    });
    await expect(dialog).toBeHidden();
  }
});

test('refused creation closes the preview even when plan revalidation fails', async ({
  newPhone,
}) => {
  const couple = await newPhone();
  const { page } = couple;
  const { app, base } = await paid(couple);
  await page.goto(app + '/timeline');
  await page.getByRole('button', { name: 'Нове посилання' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('checkbox', { name: /Ola/ }).check();
  await dialog.getByRole('button', { name: 'Переглянути' }).click();
  await expect(dialog.getByRole('article')).toContainText('Ola');
  await page.route(
    (url) => url.pathname.startsWith('/api/v1' + base + '/timeline'),
    (route) =>
      route.request().method() === 'POST'
        ? route.fulfill({ status: 403, json: { error: { code: 'feature_unavailable' } } })
        : route.fulfill({ status: 500, json: { error: { code: 'internal_error' } } }),
  );
  const failed = planRead(page, base + '/timeline', 500);
  await dialog.getByRole('button', { name: 'Створити посилання' }).click();
  await failed;
  await expect(dialog).toBeHidden();
  await expect(page.getByText('Ola')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Нове посилання' })).toHaveCount(0);
});

test('a refused vendor refresh hides both numbers during an outage', async ({ newPhone }) => {
  const couple = await newPhone();
  const { page } = couple;
  const { api, base, app, contacts } = await paid(couple);
  const vendors = base + '/budget/vendors';
  const vendor = await api('POST', vendors, { name: 'Studio', phone: '+380670013941' });
  await api('POST', contacts, {
    source: 'vendor',
    role: 'host',
    name: 'Studio',
    sourceCompany: null,
    vendorId: vendor.id,
    phoneE164: '+380670013941',
    requestId: randomUUID(),
  });
  await api('PATCH', vendors + '/' + vendor.id, { phone: '+380670013942' });
  await page.goto(app + '/timeline?tab=contacts');
  await page.getByRole('button', { name: 'Оновити номер' }).click();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toContainText('+380670013942');
  await page.route('**/refresh-vendor-phone', (route) =>
    route.fulfill({ status: 403, json: { error: { code: 'forbidden' } } }),
  );
  await page.route('**' + contacts, (route) =>
    route.fulfill({ status: 429, json: { error: { code: 'rate_limited' } } }),
  );
  const failed = planRead(page, contacts, 429);
  await dialog.getByRole('button', { name: 'Оновити номер' }).click();
  await failed;
  await expect(dialog).toBeHidden();
  await expect(page.locator('body')).not.toContainText('+380670013942');
  await expect(page.locator('a[href="tel:+380670013941"]')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Додати контакт' })).toHaveCount(0);
});

test('a deleted event requires a new choice without losing the contact draft', async ({
  newPhone,
}) => {
  const couple = await newPhone();
  const { page } = couple;
  const { api, base, app, contacts } = await wedding(couple, true);
  const {
    events: [event],
  } = await api('GET', base + '/events');
  await page.clock.install();
  await page.goto(app + '/timeline?tab=contacts');
  await page.getByRole('button', { name: 'Координатор' }).click();
  const dialog = page.getByRole('dialog');
  const name = dialog.getByLabel('Ім’я', { exact: true });
  await name.fill('Ola');
  const select = dialog.getByLabel('Подія', { exact: true });
  await select.selectOption(event.id);
  await api('DELETE', base + '/events/' + event.id + '?confirm=true');
  await refocusPlan(page, base + '/events', 200);
  await expect(select).toHaveAttribute('aria-invalid', 'true');
  await expect(select).toHaveValue('');
  await expect(dialog).toContainText('Подію видалено');
  const submit = dialog.getByRole('button', { name: 'Додати контакт' });
  const posts: unknown[] = [];
  page.on('request', (req) => {
    if (req.url().endsWith(contacts) && req.method() === 'POST') posts.push(req.postDataJSON());
  });
  await submit.click();
  await expect(name).toHaveValue('Ola');
  await select.selectOption('all');
  await submit.click();
  await expect(dialog).toBeHidden();
  expect(posts).toEqual([expect.objectContaining({ name: 'Ola', eventId: null })]);
});

test('a deleted responsible contact requires a new choice without losing item edits', async ({
  newPhone,
}) => {
  const couple = await newPhone();
  const { page } = couple;
  const { api, base, app, contacts, contactId } = await paid(couple);
  const {
    events: [event],
  } = await api('GET', base + '/events');
  const items = base + '/timeline/items';
  await api('POST', items, {
    eventId: event.id,
    title: 'First',
    startTime: '17:00',
    responsibleContactId: contactId,
  });
  await page.clock.install();
  const initial = planRead(page, contacts, 200);
  await page.goto(app + '/timeline');
  await initial;
  const editorRead = planRead(page, contacts, 200);
  await page.getByRole('button', { name: 'Змінити: First' }).click();
  await editorRead;
  const dialog = page.getByRole('dialog');
  const title = dialog.getByLabel('Що відбувається', { exact: true });
  const select = dialog.getByLabel('Відповідальний контакт', { exact: true });
  await expect(select).toHaveValue(contactId);
  await title.fill('Music');
  await api('DELETE', contacts + '/' + contactId + '?version=0');
  await refocusPlan(page, contacts, 200);
  await expect(select).toHaveValue('');
  await expect(select).toHaveAttribute('aria-invalid', 'true');
  await expect(dialog).toContainText('Контакт видалено');
  const submit = dialog.getByRole('button', { name: 'Зберегти' });
  const patches: unknown[] = [];
  page.on('request', (req) => {
    if (req.url().includes(items + '/') && req.method() === 'PATCH')
      patches.push(req.postDataJSON());
  });
  await submit.click();
  await expect(title).toHaveValue('Music');
  await select.selectOption('none');
  await submit.click();
  await expect(dialog).toBeHidden();
  expect(patches).toEqual([
    expect.objectContaining({ title: 'Music', responsibleContactId: null }),
  ]);
});

async function withGuest(couple: Client) {
  const scene = await wedding(couple);
  const family = await scene.api('POST', scene.base + '/households', {
    name: 'Ковалі',
    guests: [{ firstName: 'Орися' }],
  });
  const guestId = family.guests[0].id;
  const copy = () =>
    scene.api('POST', scene.contacts, {
      source: 'guest',
      guestId,
      requestId: randomUUID(),
      name: 'Орися',
      phoneE164: null,
      role: 'host',
    });
  await copy();
  return { ...scene, family, guestId, copy };
}

test('household confirmation sends guest ids and counts only in JSON', async ({ newDesktop }) => {
  const couple = await newDesktop();
  const { page } = couple;
  const { app, base, family, guestId, api, contacts } = await withGuest(couple);
  await page.goto(app + '/guests?household=' + family.id);
  const requests: string[] = [];
  page.on('request', (req) => {
    if (req.method() !== 'GET') requests.push(req.url());
  });
  await page.getByRole('dialog').getByRole('button', { name: 'Видалити', exact: true }).click();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toContainText('Орися');
  await expect(dialog).toContainText('1 контакт');
  const sent = page.waitForRequest(
    (req) => req.url().endsWith(base + '/guests/bulk') && req.method() === 'POST',
  );
  await dialog.getByRole('button', { name: 'Видалити', exact: true }).click();
  expect((await sent).postDataJSON()).toEqual({
    action: 'delete',
    householdIds: [family.id],
    confirm: true,
    confirmedGuestIds: [guestId],
    confirmedSeats: 0,
    confirmedDayContacts: 1,
    confirmedDietaryNotes: 0,
  });
  await expect(dialog).toBeHidden();
  for (const url of requests) {
    expect(url).not.toContain(guestId);
    expect(url).not.toMatch(/confirmed|dietary/i);
  }
  expect((await api('GET', contacts)).contacts).toEqual([]);
});

test('hard erasure can be cancelled and needs fresh consent when copies increase', async ({
  newDesktop,
}) => {
  const couple = await newDesktop();
  const { page } = couple;
  const { app, base, guestId, copy, contacts, api } = await withGuest(couple);
  await page.goto(app + '/settings/wedding');
  await page
    .getByRole('main')
    .getByRole('searchbox', { name: 'Знайти гостя за ім’ям' })
    .fill('Орися');
  const open = page.getByRole('button', { name: 'Стерти дані: Орися' });
  const dialog = page.getByRole('alertdialog');
  const confirm = async (count: number, status: number) => {
    const reply = page.waitForResponse((res) =>
      res.url().endsWith(base + '/privacy/guests/' + guestId + '/erase'),
    );
    await dialog.getByRole('button', { name: 'Стерти дані гостя' }).click();
    const res = await reply;
    expect(res.request().postDataJSON()).toEqual({ confirm: true, confirmedDayContacts: count });
    expect(res.status()).toBe(status);
  };
  await open.click();
  await expect(dialog).toContainText('Скопійовані з цього гостя контакти');
  await confirm(0, 409);
  await expect(dialog.getByRole('status')).toContainText('назавжди: 1.');
  await dialog.getByRole('button', { name: 'Скасувати' }).click();
  await expect(dialog).toBeHidden();
  expect((await api('GET', contacts)).contacts).toHaveLength(1);
  await open.click();
  await confirm(0, 409);
  await expect(dialog.getByRole('status')).toContainText('назавжди: 1.');
  await copy();
  await confirm(1, 409);
  await expect(dialog.getByRole('status')).toContainText('назавжди: 2.');
  expect((await api('GET', contacts)).contacts).toHaveLength(2);
  await confirm(2, 204);
  await expect(dialog).toBeHidden();
  await expect(page.getByText('Нікого не знайдено. Перевірте написання.')).toBeVisible();
  expect((await api('GET', contacts)).contacts).toEqual([]);
});

test('a contact removed while the preview is open must be selected and reviewed again', async ({
  newPhone,
}) => {
  const couple = await newPhone();
  const { page } = couple;
  const { api, app, contacts, contactId } = await paid(couple);
  await page.clock.install();
  await page.goto(app + '/timeline');
  await page.getByRole('button', { name: 'Нове посилання' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('checkbox', { name: /Ola/ }).check();
  const review = dialog.getByRole('button', { name: 'Переглянути' });
  await review.click();
  await expect(dialog.getByRole('article')).toContainText('Ola');
  await api('DELETE', contacts + '/' + contactId + '?version=0');
  await api('POST', contacts, {
    requestId: randomUUID(),
    source: 'manual',
    role: 'host',
    name: 'Ola',
    phone: '+380670013946',
  });
  await refocusPlan(page, contacts, 200);
  await expect(dialog.getByRole('alert')).toContainText('Подію або контакт видалено');
  await expect(dialog.getByRole('article')).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: 'Створити посилання' })).toHaveCount(0);
  await expect(review).toBeDisabled();
  const replacement = dialog.getByRole('checkbox', { name: /Ola/ });
  await expect(replacement).not.toBeChecked();
  await replacement.check();
  await review.click();
  await expect(dialog.getByRole('article')).toContainText('+380670013946');
});

test('removing the last event before publication explains why the dialog closed', async ({
  newPhone,
}) => {
  const couple = await newPhone();
  const { page } = couple;
  const { api, app, base } = await paid(couple);
  const {
    events: [event],
  } = await api('GET', base + '/events');
  await page.goto(app + '/timeline');
  await page.getByRole('button', { name: 'Нове посилання' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('checkbox', { name: /Ola/ }).check();
  await dialog.getByRole('button', { name: 'Переглянути' }).click();
  await expect(dialog.getByRole('article')).toContainText('Ola');
  await api('DELETE', base + '/events/' + event.id + '?confirm=true');
  const path = base + '/timeline/shares';
  const refused = page.waitForResponse(
    (response) => response.url().endsWith(path) && response.request().method() === 'POST',
  );
  await dialog.getByRole('button', { name: 'Створити посилання' }).click();
  expect((await refused).status()).toBe(409);
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('alert').filter({ hasText: 'Останню подію видалено' })).toBeVisible();
  expect(await api('GET', path)).toEqual([]);
});
