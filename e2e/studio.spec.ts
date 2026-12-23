import { acceptInvitation, verifyEmail } from './support/account.js';
import { apiFor } from './support/api.js';
import { subscribeStudio } from './support/billing.js';
import { email, kyivDate, PASSWORD } from './support/env.js';
import { choose, expect, test } from './support/test.js';

const LOGO = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEklEQVR4nGP4z8CAFWEXHbQSACj/P8Fu7N9hAAAAAElFTkSuQmCC',
  'base64',
);
const ACCENT = '#7a3e4a';

test('a studio runs two weddings and hands one over with its data', async ({ newDesktop }) => {
  const owner = { email: email('studio'), name: 'Ірина' };
  const couple = { email: email('pair'), name: 'Марія' };
  const helper = { email: email('helper'), name: 'Свідок Богдан' };
  const studioName = `Майстерня ${owner.email.slice(7, 13)}`;

  const studio = await newDesktop();
  const { page } = studio;
  const api = apiFor(studio.context);
  let studioId = '';
  let weddingId = '';

  await test.step('registers the studio; without a subscription it cannot add weddings', async () => {
    await page.goto('/register');
    await choose(page.getByRole('radio', { name: /^Організатор/ }));
    await page.getByLabel('Ваше ім’я').fill(owner.name);
    await page.getByLabel('Назва студії').fill(studioName);
    await page.getByLabel('E-mail').fill(owner.email);
    await page.getByLabel('Пароль', { exact: true }).fill(PASSWORD);
    await page.getByRole('button', { name: 'Створити обліковий запис' }).click();
    await page.waitForURL(/\/studio\/weddings/);
    await expect(page.getByText('Немає активної підписки')).toBeVisible();
    await expect(page.getByRole('link', { name: 'Нове весілля' })).toBeHidden();
    studioId = (await api('GET', '/auth/me')).studios[0].id;
    await verifyEmail(page, owner.email);
  });

  await test.step('subscribes to Brand', async () => {
    await subscribeStudio(api, studioId, 'studio_brand');
    await page.goto('/studio/weddings');
    await expect(page.getByText('Тариф Brand')).toBeVisible();
    await expect(page.getByText('Немає активної підписки')).toBeHidden();
  });

  await test.step('sets its logo and colour', async () => {
    await page.goto('/studio/brand');
    await page.waitForLoadState('networkidle');
    await page
      .locator('input[type=file]')
      .setInputFiles({ name: 'logo.png', mimeType: 'image/png', buffer: LOGO });
    await page.getByRole('button', { name: 'Зберегти логотип' }).click();
    await expect(page.getByRole('img', { name: 'Логотип студії' }).first()).toBeVisible();
    await page.getByRole('button', { name: `Колір ${ACCENT}` }).click();
    await page.getByRole('button', { name: 'Зберегти колір і адресу' }).click();
    await expect(page.getByText('Бренд збережено')).toBeVisible();
  });

  await test.step('draws a hall template', async () => {
    await page.goto('/studio/halls');
    await page.getByRole('button', { name: 'Новий шаблон' }).click();
    const form = page.getByRole('dialog', { name: 'Новий шаблон залу' });
    await form.getByLabel('Назва залу').fill('Садиба');
    await form.getByLabel('Круглих столів').fill('12');
    await form.getByRole('button', { name: 'Створити шаблон' }).click();
    await expect(form).toBeHidden();
    await page.goto('/studio/halls');
    await expect(page.getByText('12 столів, 120 місць · 20 × 15 м')).toBeVisible();
  });

  const createWedding = async (first: string, second: string, hall?: string) => {
    await page.goto('/studio/weddings/new');
    await page.waitForLoadState('networkidle');
    await page.getByLabel('Перше ім’я').fill(first);
    await page.getByLabel('Друге ім’я').fill(second);
    await page.getByLabel('Дата весілля').fill(kyivDate(170));
    await page.getByLabel('Місто').fill('Київ');
    if (hall) {
      await page.getByRole('combobox', { name: 'Шаблон залу' }).click();
      await page.getByRole('option', { name: new RegExp(hall) }).click();
    }
    await page.getByRole('button', { name: 'Створити весілля' }).click();
    await expect(page.getByRole('heading', { name: 'Весілля створено' })).toBeVisible();
    const href = await page.getByRole('link', { name: 'Відкрити весілля' }).getAttribute('href');
    return href!.split('/')[3]!;
  };

  await test.step('creates two weddings and invites one couple', async () => {
    await createWedding('Софія', 'Данило');
    weddingId = await createWedding('Марія', 'Андрій', 'Садиба');
    await page.getByLabel('E-mail одного з пари').fill(couple.email);
    await page.getByRole('button', { name: 'Запросити пару' }).click();
    await expect(page.getByText(couple.email).first()).toBeVisible();
    await page.goto('/studio/weddings');
    await expect(page.getByText('2 весілля в роботі')).toBeVisible();
  });

  const pair = await newDesktop();
  const pairApi = apiFor(pair.context);
  let tables = 0;
  const floorTables = async () => {
    const { events } = await pairApi('GET', `/weddings/${weddingId}/events`);
    const dinner = events.find((e: { kind: string }) => e.kind === 'banquet');
    const floor = await pairApi('GET', `/weddings/${weddingId}/events/${dinner.id}/floor`);
    return {
      path: `/weddings/${weddingId}/events/${dinner.id}/floor`,
      elements: floor.elements as { id: string; type: string; revision: number }[],
    };
  };

  await test.step('the couple accepts and finds the studio brand and hall', async () => {
    await acceptInvitation(pair.page, couple);
    await expect(pair.page.getByText(studioName).first()).toBeVisible();
    const wedding = await pairApi('GET', `/weddings/${weddingId}`);
    expect(wedding.studio).toMatchObject({ name: studioName });
    expect(wedding.brand).toMatchObject({ name: studioName, accentColor: ACCENT });
    expect(wedding.brand.logoUrl).toBeTruthy();
    expect(wedding.plan).toMatchObject({ key: 'couple_full', source: 'studio' });
    tables = (await floorTables()).elements.filter((e) => e.type === 'round').length;
    expect(tables).toBe(12);
    await pairApi('POST', `/weddings/${weddingId}/households`, {
      name: 'Мельники',
      guests: [{ firstName: 'Юрій' }, { firstName: 'Леся' }],
    });
  });

  const assistant = await newDesktop();
  const helperApi = apiFor(assistant.context);

  await test.step('the studio adds a helper who sees guests only', async () => {
    await page.goto(`/app/w/${weddingId}/settings/access`);
    await page.waitForLoadState('networkidle');
    await page.getByRole('button', { name: 'Додати помічника' }).click();
    await page.getByLabel('E-mail помічника').fill(helper.email);
    await page.getByRole('checkbox', { name: /^Гості/ }).check();
    for (const other of [/^Запрошення/, /^Зала й місця/, /^План дня/, /^Друк/, /^Дієти/]) {
      await page.getByRole('checkbox', { name: other }).uncheck();
    }
    await page.getByRole('button', { name: 'Запросити помічника' }).click();
    await expect(page.getByText(helper.email).first()).toBeVisible();

    await acceptInvitation(assistant.page, helper);
    const nav = assistant.page.getByRole('navigation', { name: 'Розділи' });
    await expect(nav.getByRole('link', { name: 'Гості' })).toBeVisible();
    for (const hidden of ['Запрошення', 'Зала й місця', 'Бюджет', 'Друк']) {
      await expect(nav.getByRole('link', { name: hidden })).toBeHidden();
    }
    await assistant.page.goto(`/app/w/${weddingId}/guests`);
    await expect(assistant.page.getByRole('button', { name: /Мельники/ }).first()).toBeVisible();
    await assistant.page.goto(`/app/w/${weddingId}/seating`);
    await expect(assistant.page.getByText('Пара не відкрила вам цей розділ.')).toBeVisible();

    // The server refuses too, not only the menu.
    const { path, elements } = await floorTables();
    const moved = await helperApi.send(
      'PATCH',
      `${path}/elements/${elements[0]!.id}`,
      { x: 100 },
      { 'if-match': String(elements[0]!.revision) },
    );
    expect(moved.status()).toBe(403);
    for (const section of ['budget', 'dietary']) {
      const read = await helperApi.send('GET', `/weddings/${weddingId}/${section}`);
      expect(read.status(), section).toBe(403);
    }
  });

  await test.step('the couple unlinks the studio and keeps everything', async () => {
    await pair.page.goto(`/app/w/${weddingId}/settings/access`);
    await pair.page.waitForLoadState('networkidle');
    await pair.page.getByRole('button', { name: 'Відключити організатора' }).click();
    const sheet = pair.page.getByRole('alertdialog', { name: /^Відключити організатора/ });
    await expect(sheet).toContainText('Гості, відповіді, зал і бюджет залишаються у вас.');
    await expect(sheet).toContainText(helper.name);
    await sheet.getByRole('button', { name: 'Відключити', exact: true }).click();
    await expect(pair.page.getByLabel('E-mail студії')).toBeVisible();

    const wedding = await pairApi('GET', `/weddings/${weddingId}`);
    expect(wedding.studio).toBeNull();
    expect((await floorTables()).elements.filter((e) => e.type === 'round')).toHaveLength(tables);
    await pair.page.goto(`/app/w/${weddingId}/guests`);
    await expect(pair.page.getByRole('button', { name: /Мельники/ }).first()).toBeVisible();
    await expect(pair.page.getByText(studioName)).toBeHidden();

    expect((await api.send('GET', `/weddings/${weddingId}`)).status()).toBe(404);
    expect((await helperApi.send('GET', `/weddings/${weddingId}`)).status()).toBe(404);
    await page.goto('/studio/weddings');
    await expect(page.getByText('1 весілля в роботі')).toBeVisible();
    await expect(page.getByRole('link', { name: 'Софія і Данило' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Марія і Андрій' })).toBeHidden();
  });
});
