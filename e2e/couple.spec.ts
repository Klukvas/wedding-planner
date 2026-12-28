import { writeFile } from 'node:fs/promises';
import type { Page } from '@playwright/test';
import { buildHouseholds } from '../scripts/synthetic/guests.js';
import { guestsCsv } from '../scripts/synthetic/csv.js';
import { createRandom } from '../scripts/synthetic/random.js';
import { apiFor, register } from './support/api.js';
import { buyCoupleFull } from './support/billing.js';
import { email, kyivDate, PASSWORD } from './support/env.js';
import { readPdf, squash } from './support/pdf.js';
import { choose, expect, TELEGRAM_IOS_UA, test, tick } from './support/test.js';
import { closeToasts } from './support/toast.js';

// The family whose answer the test follows from the CSV to the printed page.
const FAMILY = 'Гостинні';
const [MARTA, OSTAP, YEVA, VIRA] = [
  'Марта Гостинна',
  'Остап Гостинний',
  'Єва Гостинна',
  'Віра Гостинна',
];
const ALLERGY = 'Алергія на горіхи';
const DISH = 'Качка з яблуками';
const GUESTS = 150;
const TABLES = 18;

function guestList() {
  const family = {
    name: FAMILY,
    phone: '+380671234567',
    email: null,
    guests: [MARTA, OSTAP, YEVA, VIRA].map((full, i) => ({
      firstName: full!.split(' ')[0]!,
      lastName: full!.split(' ')[1]!,
      ageGroup: i === 2 ? ('child' as const) : ('adult' as const),
      side: 'partner1' as const,
      groupName: 'Родина нареченої',
      tags: [] as string[],
    })),
  };
  const others = buildHouseholds(createRandom(7), 'e2e', GUESTS - family.guests.length);
  const households = [family, ...others] as unknown as Parameters<typeof guestsCsv>[0];
  const names = households.flatMap((h) => h.guests.map((g) => `${g.firstName} ${g.lastName}`));
  // A name the rules tab can point at without ambiguity, from another family.
  const unique = others
    .flatMap((h) => h.guests.map((g) => `${g.firstName} ${g.lastName}`))
    .find((name) => names.filter((n) => n === name).length === 1)!;
  return { csv: guestsCsv(households), names, friend: unique };
}

// Counted, not matched strictly: while React replaces the server's markup two plans exist.
const seatingReady = (page: Page) =>
  expect(page.locator('[data-testid="floor-canvas"][data-ready="true"]')).toHaveCount(1);
const saved = (page: Page) =>
  expect(page.getByTestId('save-status').filter({ visible: true }).first()).toHaveAttribute(
    'data-state',
    'saved',
  );

test('a couple goes from registration to the printed plan and find-my-table', async ({
  newPhone,
  newDesktop,
}, testInfo) => {
  const list = guestList();
  const phone = await newPhone();
  const { page } = phone;
  const api = apiFor(phone.context);
  let weddingId = '';
  const at = (section: string) => `/app/w/${weddingId}/${section}`;

  await test.step('registers on the phone', async () => {
    await page.goto('/register');
    await page.getByLabel('Ваше ім’я').fill('Олена');
    await page.getByLabel('E-mail').fill(email('couple'));
    await page.getByLabel('Пароль', { exact: true }).fill(PASSWORD);
    await page.getByRole('button', { name: 'Створити обліковий запис' }).click();
    await expect(page.getByRole('link', { name: 'Створити весілля' })).toBeVisible();
  });

  await test.step('creates a wedding with three events', async () => {
    await page.getByRole('link', { name: 'Створити весілля' }).click();
    await page.getByLabel('Перше ім’я').fill('Олена');
    await page.getByLabel('Друге ім’я').fill('Тарас');
    await page.getByRole('button', { name: 'Далі' }).click();
    // Tomorrow, so that the finder is open at the end of the same run.
    await page.getByLabel('Дата весілля').fill(kyivDate(1));
    await page.getByRole('button', { name: 'Далі' }).click();
    await page.getByLabel('Місто').fill('Львів');
    await page.getByRole('button', { name: 'Далі' }).click();
    await tick(page.getByRole('checkbox', { name: /^Вечірка/ }));
    await page.getByRole('button', { name: 'Далі' }).click();
    await page.getByRole('button', { name: 'Створити весілля' }).click();
    await page.waitForURL(/\/app\/w\/[^/]+\/overview/);
    weddingId = page.url().split('/').at(-2)!;
    await expect(page.getByRole('navigation', { name: 'Розділи' })).toBeVisible();
    await page.waitForLoadState('networkidle');
    const { events } = await api('GET', `/weddings/${weddingId}/events`);
    expect(events.map((e: { kind: string }) => e.kind)).toEqual([
      'ceremony',
      'banquet',
      'afterparty',
    ]);
  });

  await test.step('adds two dishes to the dinner menu', async () => {
    await page.goto(at('settings/events'));
    await page.getByRole('button', { name: /^Святкова вечеря/ }).click();
    for (const dish of [DISH, 'Вареники з грибами']) {
      await page.getByRole('button', { name: 'Додати страву' }).click();
      const form = page.getByRole('dialog', { name: 'Нова страва' });
      await form.getByRole('textbox', { name: 'Страва' }).fill(dish);
      await form.getByRole('button', { name: 'Зберегти' }).click();
      await expect(form).toBeHidden();
      await expect(page.getByText(dish).first()).toBeVisible();
    }
  });

  await test.step('imports 150 guests from a CSV file', async () => {
    const file = testInfo.outputPath('guests-150.csv');
    await writeFile(file, list.csv);
    await page.goto(at('guests'));
    await page.getByRole('link', { name: 'Імпорт' }).click();
    await choose(page.getByRole('radio', { name: 'Файл CSV або XLSX' }));
    await page.locator('input[type=file]').setInputFiles(file);
    const preview = page.getByRole('region', { name: 'Попередній перегляд' });
    const heading = preview.getByRole('heading', { name: new RegExp(`^${GUESTS} гостей у \\d+ `) });
    // Namesake families may be merged, so the number of families is the preview's to say.
    const families = (await heading.innerText()).match(/у (\d+)/)![1];
    await page
      .getByRole('button', { name: /Додати/ })
      .last()
      .click();
    await page.waitForURL(/\/guests$/);
    await expect(page.getByText(new RegExp(`${GUESTS} гостей · ${families} `))).toBeVisible();
  });

  await test.step('designs the invitation from a template and with the helper', async () => {
    await page.goto(at('invitation'));
    // The radio itself is visually hidden; the card with the name is what a finger hits.
    // The name text alone is ambiguous while hydration swaps the markup; the radio's own label is not.
    await page
      .locator('label')
      .filter({ has: page.getByRole('radio', { name: 'Монограма' }) })
      .click();
    await expect(page.getByRole('radio', { name: 'Монограма' })).toBeChecked();
    await page.getByRole('tab', { name: 'Помічник' }).click();
    await page.getByRole('textbox', { name: 'Настрій вашого дня' }).fill('Теплий осінній сад');
    await page.getByRole('button', { name: 'Запропонувати оформлення' }).click();
    await expect(page.getByText('Залишилося генерацій: 2 з 3')).toBeVisible();
    await page.getByRole('button', { name: 'Застосувати' }).first().click();
    await expect(page.getByText('Оформлення застосовано.').first()).toBeVisible();
    // Another template takes the chosen colours off, says so, and can give them back.
    const styled = async () => (await api('GET', `/weddings/${weddingId}/site`)).tokens;
    await expect.poll(async () => Object.keys(await styled()).length).toBeGreaterThan(0);
    const proposed = await styled();
    await page.getByRole('tab', { name: 'Шаблон' }).click();
    await page.getByText('Оливка', { exact: true }).click();
    await expect.poll(styled).toEqual({});
    await page.getByRole('button', { name: 'Повернути як було' }).click();
    await expect.poll(styled).toEqual(proposed);
    await page.getByRole('button', { name: 'Опублікувати сайт' }).click();
    await expect
      .poll(async () => (await api('GET', `/weddings/${weddingId}/site`)).publishedAt)
      .toBeTruthy();
  });

  let invitePath = '';
  await test.step('sends the family its link through Telegram', async () => {
    await phone.context.route(/^https:\/\/t\.me\//, (route) =>
      route.fulfill({ contentType: 'text/html', body: '<title>Telegram</title>' }),
    );
    await page.goto(at('send'));
    await page.getByRole('searchbox', { name: 'Пошук родини' }).fill(FAMILY);
    await page.getByRole('button', { name: `Надіслати: ${FAMILY}` }).click();
    const sheet = page.getByRole('dialog');
    const [popup] = await Promise.all([
      page.waitForEvent('popup'),
      sheet.getByRole('button', { name: 'Telegram' }).click(),
    ]);
    await popup.waitForURL(/t\.me/);
    const shared = new URL(popup.url());
    expect(shared.pathname).toBe('/share/url');
    invitePath = new URL(shared.searchParams.get('url')!).pathname;
    expect(invitePath).toMatch(/^\/i\/.+/);
    await popup.close();
    await page.getByRole('button', { name: 'Так, позначити' }).click();
    await expect
      .poll(async () => {
        const { households } = await api('GET', `/weddings/${weddingId}/guests?sent=true`);
        return households.map((h: { name: string }) => h.name);
      })
      .toEqual([FAMILY]);
  });

  await test.step('the family answers inside Telegram with a dish and an allergy', async () => {
    const { page: guest } = await newPhone({ userAgent: TELEGRAM_IOS_UA });
    await guest.goto(invitePath);
    await guest.getByRole('link', { name: 'Торкніться, щоб відкрити' }).click();
    await guest.getByRole('link', { name: 'Відповісти за родину' }).click();
    await expect(guest.getByRole('heading', { name: 'Ваша відповідь' })).toBeVisible();
    for (const event of ['Церемонія', 'Святкова вечеря', 'Вечірка']) {
      const block = guest.getByRole('region', { name: event });
      await block.getByRole('button', { name: 'Усі будуть' }).click();
    }
    for (const name of ['Марта', 'Остап', 'Єва', 'Віра']) {
      await guest.getByRole('combobox', { name: `Страва: ${name}` }).selectOption({ label: DISH });
    }
    await guest
      .getByRole('button', { name: 'Додати алергії чи особливості харчування' })
      .first()
      .click();
    await guest.getByRole('textbox', { name: 'Марта', exact: true }).fill(ALLERGY);
    await guest.getByRole('checkbox', { name: /Я погоджуюся/ }).check();
    await guest.getByRole('button', { name: 'Надіслати відповідь' }).click();
    await expect(guest.getByRole('heading', { name: 'Дякуємо' })).toBeVisible();
  });

  await test.step('the couple sees the answer', async () => {
    const { households } = await api('GET', `/weddings/${weddingId}/guests?responded=true`);
    expect(households.map((h: { name: string }) => h.name)).toEqual([FAMILY]);
    const { guests } = households[0];
    expect(guests).toHaveLength(4);
    for (const g of guests) {
      expect(g.responses.map((r: { status: string }) => r.status)).toEqual([
        'attending',
        'attending',
        'attending',
      ]);
    }
    expect(guests.filter((g: { hasDietary: boolean }) => g.hasDietary)).toHaveLength(1);
    await page.goto(at('guests'));
    await page.getByRole('searchbox', { name: 'Ім’я, родина або телефон' }).fill(FAMILY);
    await page
      .getByRole('button', { name: new RegExp(FAMILY) })
      .first()
      .click();
    await expect(page.getByText(`Харчування: ${ALLERGY}`)).toBeVisible();
  });

  const desktop = await newDesktop({ storageState: await phone.context.storageState() });
  const hall = desktop.page;

  await test.step('the free plan stops at five tables, no printing', async () => {
    await hall.goto(at('seating'));
    await expect(hall.getByText('У безкоштовному тарифі лишається 5 столів.')).toBeVisible();
    await page.goto(at('print'));
    await page.getByText('Пакет для ресторану', { exact: true }).click();
    await expect(page.getByText('PDF входить до повного тарифу.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Створити PDF' })).toBeDisabled();
  });

  await test.step('buys the full plan from the locked print page', async () => {
    await page.getByRole('link', { name: 'Подивитися повний тариф' }).click();
    await buyCoupleFull(page);
    await page.getByRole('link', { name: 'Назад: Друк' }).click();
    await page.getByText('Пакет для ресторану', { exact: true }).click();
    await expect(page.getByRole('button', { name: 'Створити PDF' })).toBeEnabled();
  });

  await test.step('builds a hall of 18 tables on the computer', async () => {
    await hall.reload();
    await seatingReady(hall);
    const count = hall.getByRole('spinbutton', { name: 'Столів' });
    // Suggested from the guest list: ten to a table.
    await expect(count).toHaveAttribute('aria-valuenow', String(GUESTS / 10));
    for (let n = GUESTS / 10; n < TABLES; n += 1) await count.press('ArrowUp');
    await expect(hall.getByText(`${TABLES} столів на ${TABLES * 10} місць`)).toBeVisible();
    await hall.getByRole('button', { name: 'Розставити столи' }).click();
    await seatingReady(hall);
    await saved(hall);
    await expect(hall.getByRole('heading', { name: `Без місця ${GUESTS}` })).toBeVisible();
  });

  await test.step('adds two seating rules on the phone', async () => {
    await page.goto(at('seating'));
    await seatingReady(page);
    await page.getByRole('button', { name: /^Гості · без місця/ }).click();
    const sheet = page.getByRole('dialog', { name: 'Гості' });
    await choose(sheet.getByRole('radio', { name: /^Правила/ }));
    const addRule = async (type: 'Окремо' | 'Разом', names: string[]) => {
      await sheet.getByRole('button', { name: 'Додати правило' }).click();
      await choose(sheet.getByRole('radio', { name: type }));
      for (const name of names) {
        await sheet.getByRole('searchbox', { name: 'Додати гостя чи родину' }).fill(name);
        await sheet.getByRole('button', { name, exact: true }).click();
      }
      await sheet.getByRole('button', { name: 'Зберегти' }).click();
    };
    // Members of one family would otherwise share a table.
    await addRule('Окремо', [MARTA!, VIRA!]);
    await addRule('Разом', [OSTAP!, list.friend]);
    await expect(sheet.getByRole('button', { name: 'Видалити правило' })).toHaveCount(2);
    await saved(page);
  });

  const floorPath = async () => {
    const { events } = await api('GET', `/weddings/${weddingId}/events`);
    const dinner = events.find((e: { kind: string }) => e.kind === 'banquet');
    return `/weddings/${weddingId}/events/${dinner.id}/floor`;
  };
  /** Table number of every seated guest of the dinner, by full name. */
  const tablesByName = async () => {
    const floor = await api('GET', await floorPath());
    const labels = new Map<string, string>(
      floor.elements.map((e: { id: string; tableLabel: string }) => [e.id, e.tableLabel]),
    );
    const names = new Map<string, string>(
      floor.guests.map((g: { id: string; firstName: string; lastName: string }) => [
        g.id,
        `${g.firstName} ${g.lastName}`,
      ]),
    );
    const seated = floor.assignments.filter((a: { seat: unknown }) => a.seat);
    return {
      count: seated.length as number,
      of: new Map<string, string>(
        seated.map((a: { guestId: string; seat: { elementId: string } }) => [
          names.get(a.guestId)!,
          labels.get(a.seat.elementId)!,
        ]),
      ),
    };
  };

  let martaTable = '';
  await test.step('seats everyone within the rules', async () => {
    // The phone layout has no autoseat button, so this is done at the computer.
    await hall.reload();
    await seatingReady(hall);
    await hall.getByRole('button', { name: 'Запропонувати розсадку' }).click();
    const proposal = hall.getByRole('region', { name: 'Пропозиція розсадки' });
    await expect(proposal).toContainText(`${GUESTS} гостей отримають місця`);
    await proposal.getByRole('button', { name: 'Застосувати' }).click();
    await expect(hall.getByRole('heading', { name: 'Усі за столами' })).toBeVisible();
    await saved(hall);
    const seating = await tablesByName();
    expect(seating.count).toBe(GUESTS);
    martaTable = seating.of.get(MARTA!)!;
    expect(seating.of.get(VIRA!)).not.toBe(martaTable);
    expect(seating.of.get(OSTAP!)).toBe(seating.of.get(list.friend));
  });

  await test.step('prints the package and checks its pages and names', async () => {
    await page.goto(at('print'));
    await page.getByText('Пакет для ресторану', { exact: true }).click();
    await expect(page.getByRole('radio', { name: /^Пакет для ресторану/ })).toBeChecked();
    await tick(page.getByRole('checkbox', { name: /^Алергії та дієти/ }));
    await page.getByRole('button', { name: 'Створити PDF' }).click();
    const link = page
      .getByRole('region', { name: 'Готові файли' })
      .getByRole('link', { name: /Завантажити/ })
      .or(
        page
          .getByRole('region', { name: 'Готові файли' })
          .getByRole('button', { name: /Завантажити/ }),
      );
    await expect(link).toBeVisible({ timeout: 90_000 });
    // The notice that the PDF is being made can still lie over the ready file on the phone.
    await closeToasts(page);
    // A lost file must say why: the refusal a person reads, the reply status or what took the tap.
    const href = await link.getAttribute('href');
    const reply = page.waitForResponse((r) => !!href && r.url().endsWith(href)).catch(() => null);
    const status = async () => (await reply)?.status() ?? 'no reply';
    const refusal = page.getByRole('region', { name: 'Сповіщення' }).getByRole('alert');
    // No timeout of its own: only a refusal really shown may end the race, not the wait.
    const refused = refusal.waitFor({ timeout: 0 }).then(async () => {
      throw new Error(`The file was refused (${await status()}): ${await refusal.innerText()}`);
    });
    const saved = page.waitForEvent('download').catch(async (error: Error) => {
      throw new Error(`${error.message}; the file reply: ${await status()}`);
    });
    const [download] = await Promise.all([
      Promise.race([saved, refused]),
      link.click({ timeout: 10_000 }),
    ]);
    expect(download.suggestedFilename()).toMatch(/\.pdf$/);
    const file = testInfo.outputPath('package.pdf');
    await download.saveAs(file);

    const { pages, sizes } = await readPdf(file);
    // Plan, 3 pages of entrance list, 18 table cards by four, 150 place cards by six, kitchen.
    expect(pages).toHaveLength(1 + 3 + Math.ceil(TABLES / 4) + GUESTS / 6 + 1);
    expect(sizes[0]).toEqual([1191, 842]);
    expect(new Set(sizes.slice(1).map(String))).toEqual(new Set(['595,842']));
    expect(pages[0]).toContain('План зали');
    for (const entrance of pages.slice(1, 4)) expect(entrance).toContain('Розсадка гостей');
    const printed = (from: number, to?: number) => squash(pages.slice(from, to).join('\n'));
    const kitchen = printed(-1);
    expect(kitchen).toContain(squash('Для кухні'));
    expect(kitchen).toContain(squash(DISH));
    expect(kitchen).toContain(squash(ALLERGY));
    const missing = (text: string, names: string[]) =>
      names.filter((name) => !text.includes(squash(name)));
    expect(missing(printed(0, 1), list.names)).toEqual([]);
    expect(missing(printed(4 + Math.ceil(TABLES / 4), -1), list.names)).toEqual([]);
    // The entrance list is by surname.
    const bySurname = list.names.map((name) => name.split(' ').reverse().join(' '));
    expect(missing(printed(1, 4), bySurname)).toEqual([]);
  });

  await test.step('a guest finds her table on the day', async () => {
    const href = await page
      .getByRole('link', { name: 'Відкрити сторінку пошуку' })
      .getAttribute('href');
    const { page: guest } = await newPhone();
    // On a slow connection the name is typed before the page's scripts arrive, and must stay.
    let release = () => {};
    const typed = new Promise<void>((resolve) => (release = resolve));
    await guest.route(/\.js(\?|$)/, async (route) => {
      await typed;
      await route.continue();
    });
    await guest.goto(href!, { waitUntil: 'commit' });
    await expect(guest.getByRole('heading', { name: 'Знайдіть свій стіл' })).toBeVisible();
    await guest.getByRole('textbox', { name: /^Ім’я та прізвище/ }).fill(MARTA!);
    release();
    await guest.getByRole('button', { name: 'Знайти' }).click();
    // A public page: the surname is cut to its initial.
    await expect(guest.getByRole('heading', { name: 'Марта Г.' })).toBeVisible();
    await expect(guest.getByText(`Стіл ${martaTable}`, { exact: true })).toBeVisible();
  });
});

test('the unseated list has one order on the server and in a Ukrainian browser', async ({
  newDesktop,
}) => {
  // Sorting with the runtime's own locale once ordered the list differently on each side.
  const { context, page } = await newDesktop();
  const api = await register(context, { email: email('order'), name: 'Олена' });
  const wedding = await api('POST', '/weddings', {
    partner1Name: 'Олена',
    partner2Name: 'Тарас',
    date: kyivDate(120),
    city: 'Львів',
    locales: ['uk'],
    defaultLocale: 'uk',
    events: [{ kind: 'banquet', startTime: '17:00' }],
  });
  for (const lastName of ['Яремчук', 'Kowalska']) {
    await api('POST', `/weddings/${wedding.id}/households`, {
      name: lastName,
      guests: [{ firstName: 'Anna', lastName }],
    });
  }
  const { events } = await api('GET', `/weddings/${wedding.id}/events`);
  const floor = `/weddings/${wedding.id}/events/${events[0].id}/floor`;
  await api('PUT', floor, { widthCm: 1600, heightCm: 1000, gridCm: 20 });
  await api('POST', `${floor}/elements`, { type: 'round', x: 800, y: 500, tableLabel: '1' });

  const url = `/app/w/${wedding.id}/seating`;
  const html = await (await context.request.get(url)).text();
  const fromServer = [...html.matchAll(/>(Anna [^<]+)<\/span>/g)].map((match) => match[1]);
  expect(fromServer).toHaveLength(2);
  await page.goto(url);
  await seatingReady(page);
  const names = page.getByRole('complementary', { name: 'Гості' }).getByText(/^Anna /);
  await expect(names).toHaveCount(2);
  expect(await names.allInnerTexts()).toEqual(fromServer);
});
