import { randomUUID } from 'node:crypto';
import { buyCoupleFull } from './support/billing.js';
import {
  createShare,
  expectCopied,
  loseFirstReply,
  planRead,
  refocusPlan,
  wedding,
} from './support/day-plan.js';
import { refundWedding } from './support/legacy-share.js';
import { expect, test } from './support/test.js';

const viewport = { width: 360, height: 740 };
const draft = { label: 'Team', role: 'other', blocks: ['timeline'], contactIds: [] };

test('a paid role link still opens, copies and can be revoked after a downgrade', async ({
  newPhone,
}) => {
  const couple = await newPhone({ viewport });
  const { page } = couple;
  const { api, app, base, id } = await wedding(couple, true);
  await page.goto(app + '/billing');
  await buyCoupleFull(page);
  const { share } = await createShare(api, base, draft);
  await refundWedding(id);
  expect((await api('GET', base + '/timeline')).included).toBe(false);
  const loaded = [
    planRead(page, base + '/timeline/contacts', 200),
    planRead(page, base + '/timeline/shares', 200),
  ];
  await page.goto(app + '/timeline');
  await Promise.all(loaded);
  await expect(page.getByRole('link', { name: 'Відкрити: Team' })).toBeVisible();
  await expect(page.getByText(/Змінювати розклад/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Нове посилання' })).toHaveCount(0);
  const opened = page.waitForEvent('popup');
  await page.getByRole('link', { name: 'Відкрити: Team' }).click();
  const recipient = await opened;
  await expect(recipient).toHaveURL(share.url);
  await expect(recipient.getByRole('main').locator('#schedule')).toBeVisible();
  await recipient.close();
  await expectCopied(
    page,
    page.getByRole('button', { name: 'Копіювати посилання: Team' }),
    share.url,
  );
  await page.getByRole('button', { name: 'Відкликати посилання: Team' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Відкликати посилання' }).click();
  await expect(page.getByText('Відкликано', { exact: true })).toBeVisible();
  const result = await api.send(
    'GET',
    new URL(share.url).pathname.replace('/t/', '/public/timeline-shares/'),
  );
  expect(result.status()).toBe(410);
  expect(await result.json()).toMatchObject({ error: { code: 'link_revoked' } });
});

for (const contact of [true, false]) {
  test(
    'a lost DELETE and failed read hide the ' + (contact ? 'phone' : 'URL') + ' until retry',
    async ({ newPhone }) => {
      const couple = await newPhone({ viewport });
      const { page } = couple;
      const { api, app, base, contacts } = await wedding(couple, true);
      await page.goto(app + '/billing');
      await buyCoupleFull(page);
      const path = contact ? contacts : base + '/timeline/shares';
      const phone = '+380670013945';
      const row = contact
        ? await api('POST', contacts, {
            requestId: randomUUID(),
            source: 'manual',
            name: 'Team',
            role: 'host',
            phone,
          })
        : (await createShare(api, base, draft)).share;
      await page.goto(app + '/timeline' + (contact ? '?tab=contacts' : ''));
      const control = contact
        ? page.locator('a[href="tel:' + phone + '"]:visible')
        : page.getByRole('textbox', { name: 'Посилання: Team' });
      await expect(control).toBeVisible();
      if (contact) {
        await page.getByRole('button', { name: /Редагувати контакт.*Team/ }).click();
        await page
          .getByRole('dialog')
          .getByRole('button', { name: 'Видалити', exact: true })
          .click();
      } else await page.getByRole('button', { name: 'Відкликати посилання: Team' }).click();
      await page.route(
        (url) => url.pathname.endsWith(path + '/' + row.id),
        async (route) => {
          expect(route.request().method()).toBe('DELETE');
          expect((await route.fetch()).status()).toBe(204);
          await route.abort('failed');
        },
      );
      await page.route('**' + path, (route) =>
        route.fulfill({ status: 500, json: { error: { code: 'internal_error' } } }),
      );
      const failed = planRead(page, path, 500);
      await page
        .getByRole('alertdialog')
        .getByRole('button', { name: contact ? 'Видалити контакт' : 'Відкликати посилання' })
        .click();
      await failed;
      const warning = page.getByText(/Поки невідомо/);
      await expect(warning).toBeVisible();
      await expect(control).toHaveCount(0);
      await expect(page.locator('body')).not.toContainText(contact ? phone : row.url);
      await expect(page.getByRole('dialog')).toBeHidden();
      await expect(page.getByRole('alertdialog')).toBeHidden();
      const retry = page.getByRole('button', { name: 'Спробувати ще раз' });
      await expect(retry).toBeVisible();
      await page.unroute('**' + path);
      const fresh = planRead(page, path, 200);
      await retry.click();
      await fresh;
      await expect(warning).toHaveCount(0);
      await expect(control).toHaveCount(0);
    },
  );
}

test('a failed contact list still offers a new link and the dialog shows the error', async ({
  newPhone,
}) => {
  const couple = await newPhone({ viewport });
  const { page } = couple;
  const { app, contacts } = await wedding(couple, true);
  await page.goto(app + '/billing');
  await buyCoupleFull(page);
  await page.route('**' + contacts, (route) =>
    route.request().method() === 'GET'
      ? route.fulfill({ status: 500, json: { error: { code: 'internal_error' } } })
      : route.continue(),
  );
  const failed = planRead(page, contacts, 500);
  await page.goto(app + '/timeline');
  await failed;
  await page.getByRole('button', { name: 'Нове посилання' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('checkbox', { name: 'Контакти', exact: true })).toBeChecked();
  await expect(dialog.getByRole('button', { name: 'Спробувати ще раз' })).toBeVisible();
});

test('the newly created link has its own copy action even if the list cannot refresh', async ({
  newPhone,
}) => {
  const couple = await newPhone({ viewport });
  const { page } = couple;
  const { api, app, base } = await wedding(couple, true);
  await page.goto(app + '/billing');
  await buyCoupleFull(page);
  const path = base + '/timeline/shares';
  await createShare(api, base, { ...draft, label: 'Ведучий' });
  await page.goto(app + '/timeline');
  await page.getByRole('button', { name: 'Нове посилання' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('checkbox', { name: 'Контакти', exact: true }).uncheck();
  await dialog.getByRole('button', { name: 'Переглянути' }).click();
  await page.route('**' + path, (route) =>
    route.request().method() === 'GET'
      ? route.fulfill({ status: 500, json: { error: { code: 'internal_error' } } })
      : route.continue(),
  );
  const posted = page.waitForResponse(
    (res) => res.url().endsWith(path) && res.request().method() === 'POST',
  );
  const failed = planRead(page, path, 500);
  await dialog.getByRole('button', { name: 'Створити посилання' }).click();
  const { url } = await (await posted).json();
  await failed;
  const latest = page.getByRole('listitem').filter({ hasText: 'Щойно створено' });
  await expect(latest.getByRole('textbox')).toHaveValue(url);
  await expectCopied(
    page,
    latest.getByRole('button', { name: 'Копіювати посилання: Ведучий' }),
    url,
  );
});

test('saving a draft rechecks a deleted event and keeps the selected guest and other fields', async ({
  newPhone,
}) => {
  const couple = await newPhone({ viewport });
  const { page } = couple;
  const { api, app, base, contacts } = await wedding(couple, true);
  await api('POST', base + '/households', {
    name: 'Family',
    phone: '+491234',
    guests: [{ firstName: 'Ola' }],
  });
  const {
    events: [event],
  } = await api('GET', base + '/events');
  await page.goto(app + '/timeline?tab=contacts');
  await page.getByRole('button', { name: 'Фотограф' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Як додати', { exact: true }).selectOption('guest');
  await dialog.getByRole('button', { name: /Ola/ }).click();
  // The picker moves focus to this button on the next frame; typing before it lands goes astray.
  await expect(dialog.getByRole('button', { name: 'Вибрати інший' })).toBeFocused();
  const note = dialog.getByLabel('Приватна нотатка', { exact: true });
  await note.fill('Keep this');
  const select = dialog.getByLabel('Подія', { exact: true });
  await select.selectOption(event.id);
  await api('DELETE', base + '/events/' + event.id + '?confirm=true');
  const save = dialog.getByRole('button', { name: 'Додати без номера' });
  const reads = [planRead(page, base + '/events', 200), planRead(page, contacts, 200)];
  const rejected = page.waitForResponse(
    (res) => res.url().endsWith(contacts) && res.request().method() === 'POST',
  );
  await save.click();
  expect((await rejected).status()).toBe(404);
  await Promise.all(reads);
  await expect(select).toHaveAttribute('aria-invalid', 'true');
  await expect(note).toHaveValue('Keep this');
  await expect(dialog).toContainText('Ola');
  await select.selectOption('all');
  await save.click();
  await expect(dialog).toBeHidden();
  expect((await api('GET', contacts)).contacts).toMatchObject([
    { name: 'Ola', privateNote: 'Keep this', eventId: null, phoneE164: null },
  ]);
});

test('saving an item asks again for a vanished responsible contact and retains the title', async ({
  newPhone,
}) => {
  const couple = await newPhone({ viewport });
  const { page } = couple;
  const { api, app, base, contacts } = await wedding(couple, true);
  await page.goto(app + '/billing');
  await buyCoupleFull(page);
  const { id } = await api('POST', contacts, {
    requestId: randomUUID(),
    source: 'manual',
    name: 'Ola',
    role: 'host',
  });
  const initial = planRead(page, contacts, 200);
  await page.goto(app + '/timeline');
  await initial;
  const editor = planRead(page, contacts, 200);
  await page.getByRole('button', { name: 'Додати пункт' }).click();
  await editor;
  const dialog = page.getByRole('dialog');
  const title = dialog.getByLabel('Що відбувається', { exact: true });
  await title.fill('Music');
  await dialog.getByLabel('Початок', { exact: true }).fill('17:00');
  const person = dialog.getByLabel('Відповідальний контакт', { exact: true });
  await person.selectOption(id);
  await api('DELETE', contacts + '/' + id + '?version=0');
  const save = dialog.getByRole('button', { name: 'Додати', exact: true });
  const reads = [planRead(page, base + '/events', 200), planRead(page, contacts, 200)];
  const rejected = page.waitForResponse(
    (res) => res.url().endsWith(base + '/timeline/items') && res.request().method() === 'POST',
  );
  await save.click();
  expect((await rejected).status()).toBe(404);
  await Promise.all(reads);
  await expect(person).toHaveAttribute('aria-invalid', 'true');
  await expect(title).toHaveValue('Music');
  await person.selectOption('none');
  await save.click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText('Music', { exact: true })).toBeVisible();
});

test('retrying a lost creation after erasure requires a new entry', async ({ newPhone }) => {
  const couple = await newPhone({ viewport });
  const { page } = couple;
  const { api, app, contacts } = await wedding(couple);
  await page.goto(app + '/timeline?tab=contacts');
  await page.getByRole('button', { name: 'Додати контакт' }).click();
  const dialog = page.getByRole('dialog');
  const name = dialog.getByLabel('Ім’я', { exact: true });
  const note = dialog.getByLabel('Приватна нотатка', { exact: true });
  await name.fill('Ola');
  await note.fill('Private');
  const save = dialog.getByRole('button', { name: 'Додати контакт' });
  const lost = await loseFirstReply(page, '**' + contacts, async (response) => {
    if (!response.ok()) return;
    const { id } = await response.json();
    await api('DELETE', contacts + '/' + id + '?version=0');
  });
  await save.click();
  await expect(dialog.getByRole('alert')).toContainText('Можна безпечно повторити');
  expect(lost()).toBe(201);
  await save.click();
  await expect(dialog.getByRole('alert')).toContainText('Цей контакт уже видалено');
  await expect(name).toHaveValue('');
  await expect(note).toHaveValue('');
  await save.click();
  await expect(name).toHaveAttribute('aria-invalid', 'true');
  await name.fill('Ola');
  await note.fill('Private');
  const refused = page.waitForResponse(
    (response) => response.url().endsWith(contacts) && response.request().method() === 'POST',
  );
  await save.click();
  expect((await refused).status()).toBe(409);
  await expect(name).toHaveValue('');
  expect((await api('GET', contacts)).contacts).toEqual([]);
  await name.fill('Marta');
  await save.click();
  await expect(dialog).toBeHidden();
  expect((await api('GET', contacts)).contacts).toMatchObject([
    { name: 'Marta', privateNote: null },
  ]);
  await page.unrouteAll({ behavior: 'wait' });
});

test('the first displayed event stays selected as other events gain items', async ({
  newPhone,
}) => {
  const couple = await newPhone({ viewport });
  const { page } = couple;
  const { api, app, base } = await wedding(couple, true);
  await page.goto(app + '/billing');
  await buyCoupleFull(page);
  const second = await api('POST', base + '/events', { kind: 'ceremony', startTime: '14:00' });
  await page.clock.install();
  await page.goto(app + '/timeline');
  const dinner = page.getByRole('tab', { name: /Святкова вечеря/ });
  const ceremony = page.getByRole('tab', { name: /Церемонія/ });
  await expect(dinner).toHaveAttribute('aria-selected', 'true');
  await api('POST', base + '/timeline/items', {
    eventId: second.id,
    startTime: '14:00',
    title: 'Rings',
  });
  await refocusPlan(page, base + '/timeline', 200);
  await expect(ceremony).toContainText('1');
  await expect(dinner).toHaveAttribute('aria-selected', 'true');
  await ceremony.click();
  await expect(page.getByText('Rings', { exact: true })).toBeVisible();
  await api('DELETE', base + '/events/' + second.id + '?confirm=true');
  await refocusPlan(page, base + '/timeline', 200);
  await expect(ceremony).toHaveCount(0);
  await expect(page.getByText('Rings', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Додати пункт' })).toBeEnabled();
});

test('overlap warnings return after ordering while a PDF is still pending', async ({
  newPhone,
}) => {
  const couple = await newPhone({ viewport });
  const { page } = couple;
  const { api, app, base } = await wedding(couple, true);
  await page.goto(app + '/billing');
  await buyCoupleFull(page);
  const { events } = await api('GET', base + '/events');
  for (const [title, startTime] of [
    ['First', '17:00'],
    ['Second', '17:15'],
  ]) {
    await api('POST', base + '/timeline/items', {
      eventId: events[0].id,
      title,
      startTime,
      durationMin: 30,
    });
  }
  await page.goto(app + '/timeline');
  await expect(page.getByText('Перетинається з «First»')).toBeVisible();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**' + base + '/exports', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    await gate;
    await route.fulfill({ status: 429, json: { error: { code: 'rate_limited' } } });
  });
  const pdf = page.waitForRequest(
    (req) => req.url().endsWith(base + '/exports') && req.method() === 'POST',
  );
  await page.getByRole('button', { name: 'PDF для друку' }).click();
  await pdf;
  try {
    await page.getByRole('button', { name: 'Підняти вище: Second' }).click();
    await expect(page.getByText('Перетинається з «Second»')).toBeVisible();
  } finally {
    release();
  }
});
