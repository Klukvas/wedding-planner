import { randomUUID } from 'node:crypto';
import { acceptInvitation, verifyEmail } from './support/account.js';
import { apiFor } from './support/api.js';
import { buyCoupleFull } from './support/billing.js';
import { expectCopied, checkSignature, createShare, wedding } from './support/day-plan.js';
import { email } from './support/env.js';
import { archiveWedding, legacyShare, privateDetails } from './support/legacy-share.js';
import { expect, test } from './support/test.js';

test('a Polish schedule link keeps excluded details out of HTML and hydration', async ({
  newPhone,
}) => {
  const couple = await newPhone();
  const { id, api, app, base, contacts } = await wedding(couple, true);
  await couple.page.goto(`${app}/billing`);
  await buyCoupleFull(couple.page);
  const {
    events: [event],
  } = await api('GET', base + '/timeline');
  const household = await api('POST', base + '/households', {
    name: 'PrivateFamily841',
    phone: '+380671234567',
    guests: [{ firstName: 'PrivateGuest954' }],
  });
  const hidden = await privateDetails(id, event.id, household.guests[0].id);
  await api('PATCH', base + '/events/' + event.id, { address: 'PrivateAddress318' });
  const contact = await api('POST', contacts, {
    source: 'manual',
    requestId: randomUUID(),
    role: 'music',
    name: 'UnpickedContact678',
    phone: '+380670018732',
  });
  await api('POST', base + '/timeline/items', {
    eventId: event.id,
    title: 'PublicTitle427',
    startTime: '17:00',
    location: 'PrivateLocation142',
    responsibleContactId: contact.id,
  });
  const { share, preview } = await createShare(api, base, {
    label: 'Фото',
    role: 'photographer',
    blocks: ['timeline'],
    contactIds: [],
  });
  const { page, context } = await newPhone({ viewport: { width: 360, height: 740 } });
  const path = new URL(share.url).pathname;
  const publicPath = path.replace('/t/', '/public/timeline-shares/');
  expect(await apiFor(context)('GET', publicPath)).toEqual(preview.view);
  const response = (await page.goto(path + '?lang=pl'))!;
  const headers = response.headers();
  expect(headers['cache-control']).toContain('private');
  expect(headers['cache-control']).toContain('no-store');
  expect(headers['referrer-policy']).toBe('no-referrer');
  expect(headers['x-robots-tag']).toContain('noindex');
  await expect(page).toHaveTitle(/^Plan dnia/);
  await expect(page.getByText('PublicTitle427')).toBeVisible();
  await checkSignature(page.getByRole('main'), 'pl');
  const html = await response.text();
  const hydration = (await page.locator('script').allTextContents()).join('');
  expect(hydration).toContain('PublicTitle427');
  for (const sentinel of [
    ...hidden,
    'PrivateFamily841',
    'PrivateGuest954',
    '+380671234567',
    'PrivateAddress318',
    'PrivateLocation142',
    'UnpickedContact678',
    '+380670018732',
    contact.id,
  ]) {
    expect(html).not.toContain(sentinel);
    expect(hydration).not.toContain(sentinel);
  }
  await api('DELETE', base + '/timeline/shares/' + share.id);
  const revoked = await apiFor(context).send('GET', publicPath);
  expect(revoked.status()).toBe(410);
  expect(await revoked.json()).toMatchObject({ error: { code: 'link_revoked' } });
});

test('a timeline-only helper has no source pickers and focus returns to Add', async ({
  newDesktop,
}) => {
  const owner = await newDesktop();
  const { api, base, app, address } = await wedding(owner);
  await verifyEmail(owner.page, address);
  const helper = { email: email('dayhelper'), name: 'Богдан' };
  await api('POST', base + '/team/invites', {
    kind: 'helper',
    email: helper.email,
    sections: ['timeline'],
  });
  const { page } = await newDesktop();
  await acceptInvitation(page, helper);
  const sources: string[] = [];
  page.on('request', (req) => {
    if (req.url().includes('/contacts/sources/')) sources.push(req.url());
  });
  await page.goto(app + '/timeline?tab=contacts');
  const add = page.getByRole('button', { name: 'Додати контакт', exact: true });
  await add.press('Enter');
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByLabel('Ім’я', { exact: true })).toBeVisible();
  await expect(dialog.getByLabel('Як додати', { exact: true })).toHaveCount(0);
  await expect(dialog.getByRole('searchbox')).toHaveCount(0);
  await expect(dialog.locator('option[value="vendor"], option[value="guest"]')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(add).toBeFocused();
  expect(sources).toEqual([]);
});

test('an archived owner can revoke a link but cannot change or delete a contact', async ({
  newPhone,
}) => {
  const couple = await newPhone();
  const { page } = couple;
  const { id, api, contacts, app, base } = await wedding(couple, true);
  await page.goto(app + '/billing');
  await buyCoupleFull(page);
  const contact = await api('POST', contacts, {
    requestId: randomUUID(),
    source: 'manual',
    name: 'Ярина',
    role: 'host',
  });
  await createShare(api, base, {
    label: 'Архівна копія',
    role: 'host',
    blocks: ['timeline', 'contacts'],
    contactIds: [contact.id],
  });
  await archiveWedding(id);
  await page.goto(app + '/timeline?tab=contacts');
  await expect(page.getByText('Ярина', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Додати контакт' })).toHaveCount(0);
  await expect(
    page.getByRole('button', { name: /Редагувати контакт|Видалити контакт/ }),
  ).toHaveCount(0);
  await expect(page.getByText(/Контакти можна переглядати/)).toBeVisible();
  const denied = await api.send(
    'DELETE',
    contacts + '/' + contact.id + '?version=0&confirmActiveShare=true',
  );
  expect(denied.status()).toBe(403);
  expect(await denied.json()).toMatchObject({ error: { code: 'read_only' } });
  await page.getByRole('tab', { name: 'Розклад' }).click();
  await page.getByRole('button', { name: 'Відкликати посилання: Архівна копія' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Відкликати посилання' }).click();
  await expect(page.getByText('Відкликано', { exact: true })).toBeVisible();
  expect((await api('GET', contacts)).contacts).toMatchObject([{ id: contact.id }]);
});

test('a free couple without events can copy and revoke a legacy link but cannot create one', async ({
  newPhone,
}) => {
  const couple = await newPhone();
  const { page } = couple;
  const { id, api, app, contacts, base } = await wedding(couple, true);
  const path = await legacyShare(api, id);
  await api('POST', contacts, {
    requestId: randomUUID(),
    source: 'manual',
    name: 'Ярина',
    role: 'host',
  });
  await page.goto(`${app}/timeline`);
  await expect(page.getByText(/Змінювати розклад/)).toBeVisible();
  const copy = page.getByRole('button', { name: 'Копіювати посилання: Архівна копія' });
  const create = page.getByRole('button', { name: 'Нове посилання' });
  await expect(copy).toBeEnabled();
  await expect(create).toHaveCount(0);
  await page.getByRole('tab', { name: 'Контакти' }).click();
  await expect(page.getByText('Ярина', { exact: true })).toBeVisible();
  const {
    events: [event],
  } = await api('GET', `${base}/timeline`);
  await api('DELETE', `${base}/events/${event.id}?confirm=true`);
  await page.goto(`${app}/timeline`);
  await expect(page.getByText(/Спершу додайте подію/)).toBeVisible();
  await expect(copy).toBeEnabled();
  await expect(create).toHaveCount(0);
  const copied = await expectCopied(page, copy);
  expect(new URL(copied).pathname).toBe(path);
  const guest = await newPhone();
  await guest.page.goto(copied);
  await expect(guest.page.getByRole('heading', { name: 'План дня' })).toBeVisible();
  await page.getByRole('button', { name: 'Відкликати посилання: Архівна копія' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Відкликати посилання' }).click();
  await expect(page.getByText('Відкликано', { exact: true })).toBeVisible();
  await guest.page.reload();
  await expect(guest.page.getByRole('heading', { name: 'Посилання відкликано' })).toBeVisible();
});

test('lost creation replies refresh the lists and retry the same contact and link', async ({
  newPhone,
}) => {
  const couple = await newPhone({ viewport: { width: 360, height: 740 } });
  const { page } = couple;
  const { api, base, app, contacts } = await wedding(couple, true);
  await page.goto(app + '/billing');
  await buyCoupleFull(page);
  await page.goto(app + '/timeline?tab=contacts');
  const dialog = page.getByRole('dialog');
  const retry = async (path: string, label: string) => {
    const button = dialog.getByRole('button', { name: label, exact: true });
    const requests: string[] = [];
    await page.route('**' + path, async (route) => {
      if (route.request().method() !== 'POST') return route.continue();
      requests.push(route.request().postDataJSON().requestId);
      if (requests.length !== 1) return route.continue();
      const response = await route.fetch();
      expect(response.ok()).toBe(true);
      await route.abort('failed');
    });
    const read = page.waitForResponse(
      (res) => res.url().endsWith(path) && res.request().method() === 'GET' && res.ok(),
    );
    await button.click();
    await read;
    await expect(dialog.getByRole('alert')).toContainText('Можна безпечно повторити');
    await expect(dialog.getByRole('alert')).toBeFocused();
    if (path === contacts) {
      const source = dialog.getByLabel('Як додати', { exact: true });
      await source.selectOption('guest');
      await source.selectOption('manual');
    } else {
      await dialog.getByRole('button', { name: 'Назад' }).click();
      const addresses = dialog.getByRole('checkbox', { name: 'Адреси з мапою' });
      await addresses.uncheck();
      await addresses.check();
      await dialog.getByRole('button', { name: 'Переглянути' }).click();
    }
    await button.click();
    await expect(dialog).toBeHidden();
    expect(requests).toEqual([expect.any(String), requests[0]]);
  };
  await page.getByRole('button', { name: 'Додати контакт' }).click();
  await dialog.getByLabel('Ім’я', { exact: true }).fill('Дарина');
  await retry(contacts, 'Додати контакт');
  expect((await api('GET', contacts)).contacts).toHaveLength(1);
  await page.getByRole('tab', { name: 'Розклад' }).click();
  await page.getByRole('button', { name: 'Нове посилання' }).click();
  await dialog.getByRole('checkbox', { name: /Дарина/ }).check();
  await dialog.getByRole('button', { name: 'Переглянути' }).click();
  await retry(base + '/timeline/shares', 'Створити посилання');
  expect(await api('GET', base + '/timeline/shares')).toHaveLength(1);
});

test('long responsible names wrap in the list and ordinary options stay compact', async ({
  newDesktop,
}) => {
  const couple = await newDesktop({ viewport: { width: 1024, height: 768 } });
  const { page } = couple;
  const { api, app, contacts } = await wedding(couple, true);
  await page.goto(app + '/billing');
  await buyCoupleFull(page);
  const name = 'М'.repeat(150);
  await api('POST', contacts, { requestId: randomUUID(), source: 'manual', name, role: 'host' });
  await page.goto(app + '/timeline');
  await page.getByRole('button', { name: 'Додати пункт' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('combobox', { name: 'Відповідальний контакт' }).click();
  const list = page.getByRole('listbox');
  const option = list.getByRole('option', { name: new RegExp(name) });
  await expect(option).toBeVisible();
  expect(
    await list.evaluate(
      (el) =>
        el.getBoundingClientRect().left >= 0 &&
        el.getBoundingClientRect().right <= innerWidth &&
        el.scrollWidth <= el.clientWidth,
    ),
  ).toBe(true);
  expect(
    await option.evaluate((el) => el.scrollWidth <= el.clientWidth && el.clientHeight > 32),
  ).toBe(true);
  await page.keyboard.press('Escape');
  await dialog.getByRole('combobox').first().click();
  await expect(list.getByRole('option').first()).toHaveCSS('height', '32px');
});

test('one household confirmation erases only the copies of removed guests', async ({
  newDesktop,
}) => {
  const couple = await newDesktop();
  const { page } = couple;
  const { api, base, app, contacts } = await wedding(couple);
  const family = await api('POST', `${base}/households`, {
    name: 'Ковалі',
    guests: ['Ірина', 'Роман', 'Петро'].map((firstName) => ({ firstName })),
  });
  for (const guest of family.guests) {
    await api('POST', contacts, {
      requestId: randomUUID(),
      source: 'guest',
      name: guest.firstName,
      phoneE164: null,
      guestId: guest.id,
      role: 'other',
    });
  }
  await page.goto(`${app}/guests?household=${family.id}`);
  const panel = page.getByRole('dialog');
  await panel.getByRole('button', { name: 'Редагувати', exact: true }).click();
  await api('POST', `${base}/households/${family.id}/guests`, { firstName: 'Софія' });
  await panel.getByRole('button', { name: 'Додати людину' }).click();
  await panel.getByLabel('Ім’я', { exact: true }).last().fill('Максим');
  for (const name of ['Ірина', 'Петро']) {
    await panel.getByRole('button', { name: `Прибрати: ${name}` }).click();
  }
  await panel.getByRole('button', { name: 'Зберегти', exact: true }).click();
  const confirm = page.getByRole('alertdialog');
  await expect(confirm).toContainText('2 контакти');
  await expect(confirm).toContainText('Ірина');
  await expect(confirm).toContainText('Петро');
  for (const name of ['Ірина', 'Петро'])
    expect((await confirm.innerText()).split(name)).toHaveLength(2);
  await expect(confirm).not.toContainText('Роман');
  await expect(confirm).not.toContainText('за столами');
  expect((await api('GET', contacts)).contacts).toHaveLength(3);
  await confirm.getByRole('button', { name: 'Скасувати' }).click();
  page.once('dialog', (prompt) => void prompt.accept());
  await page.reload();
  await expect(panel).toContainText('Відновили те, що ви не встигли зберегти');
  await expect(panel.getByLabel('Ім’я', { exact: true }).last()).toHaveValue('Максим');
  await panel.getByLabel('Ім’я', { exact: true }).last().fill('Макс');
  await panel.getByRole('button', { name: 'Зберегти', exact: true }).click();
  await expect(confirm).toContainText('Ірина');
  const partial = await api('GET', `${base}/households/${family.id}`);
  expect(partial.guests.map((g: { firstName: string }) => g.firstName)).toContain('Макс');
  await confirm.getByRole('button', { name: 'Скасувати' }).click();
  await panel.getByRole('button', { name: 'Прибрати: Макс' }).click();
  await panel.getByRole('button', { name: 'Зберегти', exact: true }).click();
  await expect(confirm).toContainText('Макс');
  await expect(confirm).not.toContainText('Софія');
  await page.route(
    '**/guests/bulk',
    async (route) => {
      const response = await route.fetch();
      expect(response.ok()).toBe(true);
      await route.abort('failed');
    },
    { times: 1 },
  );
  await confirm.getByRole('button', { name: 'Зберегти й видалити' }).click();
  await expect(panel.getByRole('button', { name: 'Редагувати', exact: true })).toBeVisible();
  const after = await api('GET', `${base}/households/${family.id}`);
  expect(after.guests.map((g: { firstName: string }) => g.firstName)).toEqual(['Роман', 'Софія']);
  expect((await api('GET', contacts)).contacts.map((c: { name: string }) => c.name)).toEqual([
    'Роман',
  ]);
});

test('a concurrent guest removal needs a fresh confirmation for just the remaining guest', async ({
  newDesktop,
}) => {
  const couple = await newDesktop();
  const { page } = couple;
  const { api, base, app, contacts } = await wedding(couple);
  const family = await api('POST', base + '/households', {
    name: 'Ковалі',
    guests: ['Ірина', 'Роман', 'Петро'].map((firstName) => ({ firstName })),
  });
  const [first, remaining] = family.guests;
  for (const guest of [first, remaining]) {
    await api('POST', contacts, {
      requestId: randomUUID(),
      source: 'guest',
      name: guest.firstName,
      phoneE164: null,
      guestId: guest.id,
      role: 'other',
    });
  }
  await page.goto(`${app}/guests?household=${family.id}`);
  const panel = page.getByRole('dialog');
  const edit = panel.getByRole('button', { name: 'Редагувати', exact: true });
  const save = panel.getByRole('button', { name: 'Зберегти', exact: true });
  await edit.click();
  for (const name of ['Ірина', 'Роман']) {
    await panel.getByRole('button', { name: `Прибрати: ${name}` }).click();
  }
  await save.click();
  const question = page.getByRole('alertdialog');
  const confirm = question.getByRole('button', { name: 'Зберегти й видалити' });
  await expect(question).toContainText('2 контакти');
  await api('POST', base + '/guests/bulk', {
    action: 'delete',
    guestIds: [first.id],
    confirm: true,
    confirmedGuestIds: [first.id],
    confirmedDayContacts: 1,
  });
  await confirm.click();
  await expect(question).toBeHidden();
  await expect(panel.getByRole('alert')).toContainText('Більше не в родині: Ірина');
  const request = () => page.waitForRequest((req) => req.url().endsWith('/guests/bulk'));
  const check = request();
  await save.click();
  expect((await check).postDataJSON()).toMatchObject({ guestIds: [remaining.id], confirm: false });
  await expect(question).toContainText('1 контакт');
  await expect(question).toContainText('Роман');
  await expect(question).not.toContainText('Ірина');
  const approved = request();
  await confirm.click();
  expect((await approved).postDataJSON()).toMatchObject({
    guestIds: [remaining.id],
    confirmedGuestIds: [remaining.id],
    confirm: true,
    confirmedDayContacts: 1,
  });
  await expect(edit).toBeVisible();
  expect((await api('GET', base + '/households/' + family.id)).guests).toMatchObject([
    { firstName: 'Петро' },
  ]);
  expect((await api('GET', contacts)).contacts).toEqual([]);
});
