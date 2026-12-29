import { randomUUID } from 'node:crypto';
import { apiFor } from './support/api.js';
import { buyCoupleFull } from './support/billing.js';
import {
  checkLatePreview,
  checkPendingWrite,
  checkSignature,
  checkTargets,
  checkShareRefusal,
  doubleCreate,
  planRead,
  refocusPlan,
  wedding,
  createShare,
} from './support/day-plan.js';
import { expect, test } from './support/test.js';
import { closeToasts } from './support/toast.js';

test('a free couple manages contacts without events at 360px', async ({ newPhone }) => {
  const couple = await newPhone({ viewport: { width: 360, height: 740 } });
  const { page } = couple;
  const { api, base, contacts, app } = await wedding(couple);
  const family = await api('POST', `${base}/households`, {
    name: 'Ковалі',
    phone: '+380670013945',
    guests: [{ firstName: 'Ірина', lastName: 'Коваль' }],
  });
  await page.goto(`${app}/timeline`);
  await expect(page.getByText(/Змінювати розклад/)).toBeVisible();
  await page.getByRole('tab', { name: 'Контакти' }).click();
  await expect(page).toHaveURL(/timeline\?tab=contacts$/);
  await expect(page.getByText(/Змінювати розклад/)).toBeHidden();
  await page.goBack();
  await expect(page.getByRole('tab', { name: 'Розклад' })).toHaveAttribute('aria-selected', 'true');
  await page.goForward();
  await expect(page.getByRole('tab', { name: 'Контакти' })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  const tab = page.getByRole('tab', { name: 'Контакти' });
  await tab.press('ArrowLeft');
  await expect(page).toHaveURL(/timeline$/);
  const schedule = page.getByRole('tab', { name: 'Розклад', exact: true });
  await expect(schedule).toHaveAttribute('aria-selected', 'true');
  await expect(schedule).toBeFocused();
  await expect(page.getByRole('tabpanel', { name: 'Розклад', exact: true })).toBeVisible();
  await expect(page.getByRole('tabpanel', { name: 'Контакти', exact: true })).toBeHidden();
  await page.goBack();
  await expect(page).toHaveURL(/timeline\?tab=contacts$/);
  await expect(tab).toHaveAttribute('aria-selected', 'true');
  await page.reload();
  await page.getByRole('button', { name: 'Координатор' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByLabel('Роль', { exact: true })).toHaveValue('coordinator');
  await dialog.getByLabel('Ім’я', { exact: true }).fill('Дарина');
  await dialog.getByLabel('Телефон', { exact: true }).fill('+380 (67) 001-39-40');
  await dialog.getByLabel('Приватна нотатка', { exact: true }).fill('Лише для пари');
  await expect(dialog).toContainText('ніколи не видно за посиланням');
  expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await dialog.getByRole('button', { name: 'Додати контакт' }).click();
  const call = page.getByRole('link', { name: /Зателефонувати.*Дарина/ });
  await expect(call).toHaveAttribute('href', 'tel:+380670013940');
  await expect(page.getByText('Лише для пари')).toHaveCount(0);
  const {
    contacts: [saved],
  } = await api('GET', contacts);
  expect(saved).toMatchObject({
    name: 'Дарина',
    role: 'coordinator',
    privateNote: 'Лише для пари',
  });

  await page.getByRole('button', { name: /Редагувати контакт.*Дарина/ }).click();
  await api('PATCH', `${contacts}/${saved.id}`, { version: saved.version, company: 'Студія' });
  const name = dialog.getByLabel('Ім’я', { exact: true });
  await name.fill('Дарина Лис');
  await dialog.getByRole('button', { name: 'Зберегти' }).click();
  await expect(dialog.getByRole('alert')).toContainText('Хтось уже змінив');
  await expect(dialog.getByRole('alert')).toBeFocused();
  await expect(dialog.getByRole('alert')).toBeInViewport();
  await expect(name).toHaveValue('Дарина Лис');
  await dialog.getByRole('button', { name: 'Завантажити нову версію' }).click();
  await expect(dialog.getByLabel('Компанія', { exact: true })).toHaveValue('Студія');
  await name.fill('Дарина Лис');
  await dialog.getByRole('button', { name: 'Зберегти' }).click();
  await expect(page.getByText('Дарина Лис', { exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Додати контакт' }).click();
  await dialog.getByLabel('Як додати', { exact: true }).selectOption('guest');
  await dialog.getByRole('searchbox').fill('ков');
  await dialog.getByRole('button', { name: /Ірина Коваль/ }).click();
  // The picker moves focus to this button on the next frame; typing before it lands goes astray.
  await expect(dialog.getByRole('button', { name: 'Вибрати інший' })).toBeFocused();
  await expect(dialog).toContainText('спільний номер родини');
  await expect(dialog).toContainText('+380670013945');
  const role = dialog.getByLabel('Роль', { exact: true });
  const arrival = dialog.getByLabel('Час прибуття', { exact: true });
  const note = dialog.getByLabel('Приватна нотатка', { exact: true });
  await role.selectOption('witness');
  await arrival.fill('13:45');
  await note.fill('Keep this');
  await api('PATCH', `${base}/households/${family.id}`, {
    version: family.version,
    phone: '+380670013946',
  });
  await checkPendingWrite(
    page,
    contacts,
    'POST',
    dialog.getByRole('button', { name: 'Додати контакт' }),
    async () => {
      await expect(dialog.getByLabel('Як додати', { exact: true })).toBeDisabled();
      await expect(dialog.getByRole('button', { name: 'Вибрати інший' })).toBeDisabled();
      await expect(dialog.getByLabel('Компанія', { exact: true })).toBeDisabled();
      await page.keyboard.press('Escape');
      await expect(dialog).toBeVisible();
    },
  );
  await expect(dialog.getByRole('alert')).toContainText('Виберіть контакт ще раз');
  await expect(dialog.getByRole('searchbox')).toHaveValue('');
  await expect(dialog).not.toContainText('+380670013945');
  await expect(role).toHaveValue('witness');
  await expect(arrival).toHaveValue('13:45');
  await expect(note).toHaveValue('Keep this');
  await dialog.getByRole('button', { name: /Ірина Коваль.*380670013946/ }).click();
  await dialog.getByRole('button', { name: 'Додати контакт' }).click();
  await expect(page.getByRole('link', { name: /Зателефонувати.*Ірина/ })).toHaveAttribute(
    'href',
    'tel:+380670013946',
  );
  expect((await api('GET', contacts)).contacts).toContainEqual(
    expect.objectContaining({
      guestId: family.guests[0].id,
      role: 'witness',
      arrivalTime: '13:45',
      privateNote: 'Keep this',
    }),
  );
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await closeToasts(page, 'Збережено');
  await page.getByRole('button', { name: /Редагувати контакт.*Дарина Лис/ }).click();
  await dialog.getByRole('button', { name: 'Видалити', exact: true }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Видалити контакт' }).click();
  await expect(page.getByRole('alertdialog')).toBeHidden();
  await expect(dialog).toBeHidden();
  await expect(call).toHaveCount(0);
  expect((await api('GET', contacts)).contacts).toHaveLength(1);
});

test('a paid couple copies a vendor, updates the number and assigns the contact', async ({
  newPhone,
}) => {
  const couple = await newPhone();
  const { page } = couple;
  const { api, base, app, contacts } = await wedding(couple, true);
  await page.goto(`${app}/billing`);
  await buyCoupleFull(page);
  const vendors = `${base}/budget/vendors`;
  const vendor = await api('POST', vendors, {
    name: 'Кадр',
    contactName: 'Марта',
    phone: '+380670013941',
  });
  await page.goto(`${app}/timeline?tab=contacts`);
  await page.getByRole('button', { name: 'Фотограф' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Як додати', { exact: true }).selectOption('vendor');
  await dialog.getByRole('searchbox').fill('+380 (67) 001-39-41');
  await dialog.getByRole('button', { name: /Марта/ }).click();
  // The picker moves focus to this button on the next frame; typing before it lands goes astray.
  await expect(dialog.getByRole('button', { name: 'Вибрати інший' })).toBeFocused();
  await expect(dialog.getByLabel('Компанія', { exact: true })).toHaveValue('Кадр');
  const event = dialog.getByLabel('Подія', { exact: true });
  const {
    events: [chosen],
  } = await api('GET', base + '/events');
  await event.selectOption(chosen.id);
  await dialog.getByLabel('Компанія', { exact: true }).fill('Студія');
  await api('PATCH', vendors + '/' + vendor.id, { name: 'Новий кадр' });
  await dialog.getByRole('button', { name: 'Додати контакт' }).click();
  await expect(dialog.getByRole('alert')).toContainText('Виберіть контакт ще раз');
  await expect(dialog.getByLabel('Компанія', { exact: true })).toHaveValue('');
  await expect(event).toHaveValue(chosen.id);
  await dialog.getByRole('button', { name: /Марта.*Новий кадр/ }).click();
  await expect(dialog.getByRole('button', { name: 'Вибрати інший' })).toBeFocused();
  await dialog.getByLabel('Компанія', { exact: true }).fill('Студія');
  const copy = page.waitForRequest(
    (req) => req.method() === 'POST' && req.url().endsWith(contacts),
  );
  await dialog.getByRole('button', { name: 'Додати контакт' }).click();
  expect((await copy).postDataJSON()).toMatchObject({
    vendorId: vendor.id,
    name: 'Марта',
    phoneE164: '+380670013941',
    sourceCompany: 'Новий кадр',
    company: 'Студія',
  });
  const call = page.getByRole('link', { name: /Зателефонувати.*Марта/ });
  await expect(call).toHaveAttribute('href', 'tel:+380670013941');
  const {
    contacts: [saved],
  } = await api('GET', contacts);
  await closeToasts(page, 'Збережено');
  await page.getByRole('button', { name: /Редагувати контакт.*Марта/ }).click();
  await expect(dialog.getByLabel('Телефон', { exact: true })).toHaveValue('+380670013941');
  await expect(dialog).not.toContainText('може знову відкритися');
  const { share } = await createShare(api, base, {
    role: 'host',
    label: 'Initial',
    blocks: ['contacts'],
    contactIds: [saved.id],
  });
  await dialog.getByLabel('Телефон', { exact: true }).fill('+380670013943');
  await checkPendingWrite(
    page,
    contacts + '/' + saved.id,
    'PATCH',
    dialog.getByRole('button', { name: 'Зберегти' }),
    async () => {
      await expect(dialog.getByLabel('Телефон', { exact: true })).toBeDisabled();
      await expect(dialog.getByLabel('Роль', { exact: true })).toBeDisabled();
      await expect(dialog.getByLabel('Приватна нотатка', { exact: true })).toBeDisabled();
    },
  );
  const warning = page.getByRole('alertdialog');
  await expect(warning).toContainText('може знову відкритися');
  await warning.getByRole('button', { name: 'Скасувати' }).click();
  await expect(dialog.getByLabel('Телефон', { exact: true })).toHaveValue('+380670013943');
  await dialog.getByLabel('Телефон', { exact: true }).fill('+380670013947');
  await dialog.getByLabel('Компанія', { exact: true }).fill('Кадр Плюс');
  await dialog.getByRole('button', { name: 'Зберегти' }).click();
  await expect(warning).toContainText('може знову відкритися');
  const patch = page.waitForRequest(
    (req) => req.method() === 'PATCH' && req.url().endsWith('/contacts/' + saved.id),
  );
  await warning.getByRole('button', { name: 'Зберегти' }).click();
  expect((await patch).postDataJSON()).toMatchObject({
    confirmActiveShare: true,
    phone: '+380670013947',
    company: 'Кадр Плюс',
  });
  await expect(dialog).toBeHidden();
  await api('DELETE', `${base}/timeline/shares/${share.id}`);
  await api('PATCH', `${vendors}/${vendor.id}`, { phone: '+380670013942' });
  await page.clock.install();
  await page.reload();
  await expect(page.getByText(/Новий номер підрядника/)).toContainText('+380670013942');
  await expect(call).toHaveAttribute('href', 'tel:+380670013947');
  await page.getByRole('button', { name: 'Оновити номер' }).click();
  await expect(warning).not.toContainText('може знову відкритися');
  const [shown] = (await api('GET', contacts)).contacts;
  await api('PATCH', `${contacts}/${saved.id}`, { version: shown.version, company: 'Photo' });
  await api('PATCH', `${vendors}/${vendor.id}`, { phone: '+380670013944' });
  await refocusPlan(page, contacts, 200);
  await expect(page.getByText(/Новий номер підрядника/)).toContainText('+380670013944');
  await expect(warning).toContainText('+380670013942');
  const refreshed = planRead(page, contacts, 200);
  const stale = page.waitForResponse((res) => res.url().endsWith('/refresh-vendor-phone'));
  await warning.getByRole('button', { name: 'Оновити номер' }).click();
  const rejected = await stale;
  expect(rejected.status()).toBe(409);
  expect(rejected.request().postDataJSON()).toEqual({
    version: shown.version,
    phoneE164: '+380670013942',
    vendorUpdatedAt: shown.vendorPhoneChange.vendorUpdatedAt,
  });
  await refreshed;
  await expect(warning).toBeHidden();
  await page.getByRole('button', { name: 'Оновити номер' }).click();
  await expect(warning).toContainText('+380670013944');
  await createShare(api, base, {
    role: 'host',
    label: 'Team',
    blocks: ['contacts'],
    contactIds: [saved.id],
  });
  const challenge = page.waitForResponse((res) => res.url().endsWith('/refresh-vendor-phone'));
  await warning.getByRole('button', { name: 'Оновити номер' }).click();
  const refused = await challenge;
  expect(refused.status()).toBe(409);
  expect(refused.request().postDataJSON()).not.toHaveProperty('confirmActiveShare');
  await expect(warning).toContainText('може знову відкритися');
  const refresh = page.waitForRequest((req) => req.url().endsWith('/refresh-vendor-phone'));
  await warning.getByRole('button', { name: 'Оновити номер' }).click();
  expect((await refresh).postDataJSON()).toMatchObject({
    phoneE164: '+380670013944',
    confirmActiveShare: true,
  });
  await expect(call).toHaveAttribute('href', 'tel:+380670013944');
  const {
    contacts: [contact],
  } = await api('GET', contacts);
  await page.getByRole('tab', { name: 'Розклад' }).click();
  await page.getByRole('button', { name: 'Додати пункт' }).click();
  await dialog.getByLabel('Що відбувається', { exact: true }).fill('Фотосесія');
  await dialog.getByLabel('Початок', { exact: true }).fill('17:30');
  await dialog.getByLabel('Відповідальний контакт', { exact: true }).selectOption(contact.id);
  await dialog.getByRole('button', { name: 'Додати', exact: true }).click();
  await expect(page.getByText('Фотосесія', { exact: true })).toBeVisible();
  await expect(call).toHaveAttribute('href', 'tel:+380670013944');
  const { events } = await api('GET', `${base}/timeline`);
  expect(events[0].items[0]).toMatchObject({
    responsible: null,
    responsibleContact: { id: contact.id, name: 'Марта' },
  });
  await checkShareRefusal(page);
});

test('a host sees the reviewed contact and no other person at 360px', async ({ newPhone }) => {
  const viewport = { width: 360, height: 740 };
  const couple = await newPhone({ viewport });
  const { page } = couple;
  const { api, base, app, contacts } = await wedding(couple, true);
  await page.goto(`${app}/billing`);
  await buyCoupleFull(page);
  const timeline = `${base}/timeline`;
  const {
    events: [event],
  } = await api('GET', timeline);
  await api('PATCH', `${base}/events/${event.id}`, { address: 'Ринок, 5' });
  const selected = await api('POST', contacts, {
    requestId: randomUUID(),
    source: 'manual',
    name: 'Орися Ліс',
    role: 'coordinator',
    phone: '+380670013943',
    eventId: event.id,
    arrivalTime: '16:20',
    callFor: 'Зустріч гостей',
    privateNote: 'SecretCoordinationNote',
    email: 'onlyhere@example.test',
  });
  const hidden = await api('POST', contacts, {
    requestId: randomUUID(),
    source: 'manual',
    name: 'Таємна Особа',
    role: 'music',
    phone: '+380670013944',
  });
  await api('POST', `${timeline}/items`, {
    eventId: event.id,
    title: 'Перший танець',
    startTime: '18:00',
    description: 'Після вечері',
    responsibleContactId: hidden.id,
    responsible: 'PrivateAssignment',
  });
  await page.goto(`${app}/timeline`);
  await page.getByRole('button', { name: 'Нове посилання' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByLabel('Для кого', { exact: true })).toHaveValue('host');
  await expect(dialog.getByLabel('Назва посилання', { exact: true })).toHaveValue('Ведучий');
  const review = dialog.getByRole('button', { name: 'Переглянути' });
  const create = dialog.getByRole('button', { name: 'Створити посилання' });
  await expect(review).toBeDisabled();
  const pick = dialog.getByRole('checkbox', { name: /Орися Ліс.*Координатор.*380670013943/ });
  await expect(pick).not.toBeChecked();
  await expect(dialog.getByRole('checkbox', { name: /Таємна Особа/ })).not.toBeChecked();
  await pick.check();
  const checkCreation = await checkLatePreview(page, dialog, review, create);
  const article = dialog.getByRole('article');
  const announced = dialog
    .getByText('Усі, хто отримає посилання, побачать ці номери.', { exact: true })
    .locator('..')
    .getByRole('listitem');
  await expect(announced).toHaveText(['Орися Ліс · +380670013943']);
  await expect(article).toContainText('Після вечері');
  await expect(article).toContainText('16:20');
  await expect(article).toContainText('Зустріч гостей');
  await expect(article).not.toContainText('Таємна Особа');
  await article.getByRole('button', { name: /^pl$/i }).click();
  await expect(article).toContainText('Dla prowadzącego');
  await expect(page).toHaveURL(new RegExp(`${app}/timeline$`));
  await api('PATCH', `${contacts}/${selected.id}`, { version: 0, phone: '+380670013946' });
  const response = page.waitForResponse(
    (res) => res.url().endsWith('/timeline/shares/preview') && res.ok(),
  );
  await checkCreation();
  await expect(dialog.getByRole('alert')).toContainText('План змінився');
  await expect(announced).toHaveText(['Орися Ліс · +380670013946']);
  await expect(create).toBeEnabled();
  expect(await api('GET', `${timeline}/shares`)).toEqual([]);
  const preview = await (await response).json();
  await expect(article.getByRole('link', { name: /Подзвонити.*Орися/ })).toHaveAttribute(
    'href',
    'tel:+380670013946',
  );
  await expect(dialog).toContainText('Посилання закриється');
  expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  const sections = article.locator('section[id]');
  await expect(sections).toHaveCount(3);
  const jumps = article.getByRole('navigation', { name: 'Розділи' }).getByRole('link');
  expect(await jumps.evaluateAll((links) => links.map((a) => a.getAttribute('href')))).toEqual(
    await sections.evaluateAll((list) => list.map((section) => `#${section.id}`)),
  );
  const reviewedSections = await sections.allTextContents();
  const posted = page.waitForRequest(
    (req) => req.url().endsWith('/timeline/shares') && req.method() === 'POST',
  );
  await doubleCreate(page, dialog, create);
  expect((await posted).postDataJSON().fingerprint).toBe(preview.fingerprint);
  expect(await api('GET', `${timeline}/shares`)).toHaveLength(1);
  const open = page.getByRole('link', { name: 'Відкрити: Ведучий' });
  await expect(open).toBeVisible();
  const path = new URL((await open.getAttribute('href'))!).pathname;
  const guest = await newPhone({ viewport });
  expect(
    await apiFor(guest.context)('GET', path.replace('/t/', '/public/timeline-shares/')),
  ).toEqual(preview.view);
  const html = await (await guest.page.goto(path))!.text();
  const published = guest.page.locator('main section[id]:visible');
  await expect(published).toHaveCount(3);
  expect(await published.allTextContents()).toEqual(reviewedSections);
  for (const sentinel of [
    'Таємна Особа',
    '+380670013944',
    'PrivateAssignment',
    'SecretCoordinationNote',
    'onlyhere@example.test',
    hidden.id,
    selected.id,
  ]) {
    expect(html).not.toContain(sentinel);
  }
  await expect(guest.page.getByRole('link', { name: 'Відкрити мапу' })).toHaveAttribute(
    'href',
    /^https:\/\/www\.google\.com\/maps\/search/,
  );
  await guest.page.getByRole('link', { name: 'Контакти', exact: true }).click();
  const call = guest.page.getByRole('link', { name: /Подзвонити.*Орися/ });
  await expect(call).toHaveAttribute('href', 'tel:+380670013946');
  await expect(call).toBeInViewport();
  await checkSignature(guest.page.getByRole('main'), 'uk');
  await checkTargets(guest.page.getByRole('main'), 9);
  await call.focus();
  await guest.page.keyboard.press('Tab');
  await expect(guest.page.getByRole('link', { name: 'Відкрити мапу' })).toBeFocused();
  await guest.page.keyboard.press('Shift+Tab');
  await expect(call).toBeFocused();
  expect(await guest.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
    true,
  );
  await page.getByRole('tab', { name: 'Контакти' }).click();
  await page.getByRole('button', { name: /Редагувати контакт.*Орися/ }).click();
  await expect(dialog).toContainText('може знову відкритися');
  await dialog.getByRole('button', { name: 'Скасувати' }).click();
  await page.getByRole('tab', { name: 'Розклад' }).click();
  await page.getByRole('button', { name: 'Відкликати посилання: Ведучий' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Відкликати посилання' }).click();
  await expect(page.getByRole('alertdialog')).toBeHidden();
  await expect(page.getByText('Відкликано', { exact: true })).toBeVisible();
  await expect(open).toHaveCount(0);
  await guest.page.reload();
  await expect(guest.page.getByRole('heading', { name: 'Посилання відкликано' })).toBeVisible();
  await expect(call).toHaveCount(0);
});
