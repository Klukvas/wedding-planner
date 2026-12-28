import type { Page } from '@playwright/test';
import { register } from './support/api.js';
import { email, kyivDate } from './support/env.js';
import { choose, expect, TELEGRAM_IOS_UA, test } from './support/test.js';

const FAMILY = 'Ковальчуки';
const PEOPLE = [
  ['Ірина', 'adult'],
  ['Петро', 'adult'],
  ['Дарина', 'teen'],
  ['Марко', 'child'],
  ['Ганна', 'adult'],
] as const;
const PARTY = 'Вечірка';

interface Guest {
  firstName: string;
  isPlusOne: boolean;
  responses: { eventId: string; status: string }[];
}

/** Opens the reply form from an invitation link, past the envelope. */
async function openReply(page: Page, invitePath: string) {
  await page.goto(invitePath);
  await page.getByRole('link', { name: 'Торкніться, щоб відкрити' }).click();
  await page.getByRole('link', { name: 'Відповісти за родину' }).click();
  await expect(page.getByRole('heading', { name: 'Ваша відповідь' })).toBeVisible();
}

test('a household of five with a child and a plus-one replies on the phone', async ({
  newPhone,
}) => {
  const couple = await newPhone();
  const api = await register(couple.context, { email: email('household'), name: 'Олена' });
  const wedding = await api('POST', '/weddings', {
    partner1Name: 'Олена',
    partner2Name: 'Тарас',
    date: kyivDate(150),
    city: 'Львів',
    locales: ['uk', 'pl', 'en'],
    defaultLocale: 'uk',
    events: [
      { kind: 'ceremony', startTime: '15:00' },
      { kind: 'banquet', startTime: '17:00' },
      { kind: 'afterparty', startTime: '23:00' },
    ],
  });
  const household = await api('POST', `/weddings/${wedding.id}/households`, {
    name: FAMILY,
    plusOnesAllowed: 1,
    guests: PEOPLE.map(([firstName, ageGroup]) => ({ firstName, lastName: 'Ковальчук', ageGroup })),
  });
  const link = await api('POST', `/weddings/${wedding.id}/households/${household.id}/invite-link`);
  const invitePath = new URL(link.url).pathname;
  const { events } = await api('GET', `/weddings/${wedding.id}/events`);

  /** "name" -> statuses for ceremony, dinner and party, as the couple's API reports them. */
  const answers = async () => {
    const { guests } = await api('GET', `/weddings/${wedding.id}/households/${household.id}`);
    return Object.fromEntries(
      (guests as Guest[]).map((g) => [
        g.firstName,
        events.map(
          (e: { id: string }) =>
            g.responses.find((r) => r.eventId === e.id)?.status ?? 'unanswered',
        ),
      ]),
    );
  };
  const all = (statuses: string[]) =>
    Object.fromEntries([...PEOPLE.map(([name]) => name), 'Оленка'].map((n) => [n, statuses]));

  const { page } = await newPhone({ userAgent: TELEGRAM_IOS_UA });
  const block = (event: string) => page.getByRole('region', { name: event });
  const reply = (name: string, event: string) =>
    page.getByRole('radiogroup', { name: `${name}, ${event}` });

  await test.step('opens inside Telegram and answers two events of three', async () => {
    await openReply(page, invitePath);
    expect(await page.evaluate('navigator.userAgent')).toContain('Telegram-iOS');
    await page.getByRole('button', { name: 'Додати супутника' }).click();
    const companion = page.getByRole('group', { name: 'Супутник' });
    await companion.getByRole('textbox', { name: 'Ім’я' }).fill('Оленка');
    await companion.getByRole('textbox', { name: 'Прізвище' }).fill('Бойко');
    for (const event of ['Церемонія', 'Святкова вечеря']) {
      await block(event).getByRole('button', { name: 'Усі будуть' }).click();
    }
    await page.getByRole('button', { name: 'Надіслати відповідь' }).click();
    await expect(page.getByRole('heading', { name: 'Дякуємо' })).toBeVisible();
    const replies = await answers();
    expect(Object.keys(replies)).toHaveLength(6);
    expect(replies).toEqual(all(['attending', 'attending', 'unanswered']));
  });

  await test.step('changes the reply later', async () => {
    await page.getByRole('button', { name: 'Змінити відповідь' }).click();
    await page.getByRole('button', { name: 'Прибрати супутника' }).click();
    const warning = page.getByRole('group', { name: /Прибрати супутника.*Оленка/ });
    await expect(warning).toContainText('Пов’язані дані можуть зникнути назавжди.');
    await warning.getByRole('button', { name: 'Залишити' }).click();
    await expect(warning).toBeHidden();
    await choose(reply('Марко', 'Святкова вечеря').getByRole('radio', { name: 'Не буде' }));
    await choose(reply('Ірина', PARTY).getByRole('radio', { name: 'Буде', exact: true }));
    await page.getByRole('button', { name: 'Зберегти зміни' }).click();
    await expect(page.getByRole('heading', { name: 'Дякуємо' })).toBeVisible();
    const replies = await answers();
    expect(replies['Марко']).toEqual(['attending', 'declined', 'unanswered']);
    expect(replies['Ірина']).toEqual(['attending', 'attending', 'attending']);
    expect(replies['Оленка']).toEqual(['attending', 'attending', 'unanswered']);
  });

  await test.step('reads the form in Polish, English and Ukrainian', async () => {
    await page.reload();
    for (const [language, heading, coming] of [
      ['Polski', 'Wasza odpowiedź', 'Będzie'],
      ['English', 'Your reply', 'Coming'],
      ['Українська', 'Ваша відповідь', 'Буде'],
    ]) {
      await page.getByRole('link', { name: new RegExp(language!) }).click();
      await expect(page.getByRole('heading', { name: heading! })).toBeVisible();
      await expect(page.locator('html')).toHaveAttribute(
        'lang',
        language === 'Polski' ? 'pl' : language === 'English' ? 'en' : 'uk',
      );
      await expect(page.getByRole('radio', { name: coming!, exact: true }).first()).toBeAttached();
    }
    await expect(
      reply('Марко', 'Святкова вечеря').getByRole('radio', { name: 'Не буде' }),
    ).toBeChecked();
  });

  const before = await answers();
  await test.step('cannot change anything after the deadline', async () => {
    // The form is open when the couple moves the deadline into the past.
    await choose(reply('Петро', 'Святкова вечеря').getByRole('radio', { name: 'Не буде' }));
    await couple.page.goto(`/app/w/${wedding.id}/settings/wedding`);
    await couple.page.waitForLoadState('networkidle');
    const field = couple.page.getByLabel(/^Відповісти до/);
    await field.fill(kyivDate(-1));
    await couple.page
      .locator('form')
      .filter({ has: field })
      .getByRole('button', { name: 'Зберегти' })
      .click();
    await expect
      .poll(async () => (await api('GET', `/weddings/${wedding.id}`)).rsvpDeadline)
      .toBe(kyivDate(-1));

    await page.getByRole('button', { name: 'Зберегти зміни' }).click();
    await expect(page.getByRole('region', { name: 'Це не надіслано' })).toBeVisible();
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Термін відповіді минув' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Змінити відповідь' })).toBeHidden();
    await expect(page.getByRole('button', { name: /Зберегти зміни|Надіслати/ })).toBeHidden();
    expect(await answers()).toEqual(before);
  });

  await test.step('cannot open a revoked link', async () => {
    const { page: owner } = couple;
    await owner.goto(`/app/w/${wedding.id}/guests`);
    await owner
      .getByRole('button', { name: new RegExp(FAMILY) })
      .first()
      .click();
    await owner.getByRole('button', { name: 'Інші дії з посиланням' }).click();
    await owner.getByRole('menuitem', { name: 'Вимкнути посилання' }).click();
    await owner
      .getByRole('alertdialog', { name: 'Вимкнути посилання?' })
      .getByRole('button', { name: 'Вимкнути посилання' })
      .click();
    await expect(owner.getByText('Старе посилання більше не відкривається.')).toBeVisible();

    const dead = page.getByRole('heading', { name: 'Це посилання більше не діє' });
    // The browser that answered keeps its session; it must be cut off too.
    await page.reload();
    await expect(dead).toBeVisible();
    const { page: stranger } = await newPhone({ userAgent: TELEGRAM_IOS_UA });
    await stranger.goto(invitePath);
    await expect(
      stranger.getByRole('heading', { name: 'Це посилання більше не діє' }),
    ).toBeVisible();
    await expect(stranger.getByText('Ковальчук')).toBeHidden();
  });
});
