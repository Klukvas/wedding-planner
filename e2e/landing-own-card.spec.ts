import type { Page } from '@playwright/test';
import en from '../messages/en/landing.json' with { type: 'json' };
import pl from '../messages/pl/landing.json' with { type: 'json' };
import uk from '../messages/uk/landing.json' with { type: 'json' };
import { register } from './support/api.js';
import { email, kyivDate, PASSWORD } from './support/env.js';
import { expect, test } from './support/test.js';

/**
 * The card "Створіть своє", second in the invitation row: typed names show on it at once,
 * survive the seam of the endless row, and arrive in the new wedding without ever being in an
 * address.
 */
const own = uk.templates.own;
const STORED = 'wp-draft:start-wedding';

const LANDING = { uk, pl, en };
type Lang = keyof typeof LANDING;

const hydrated = (page: Page, lang: Lang = 'uk') =>
  expect(page.getByRole('button', { name: LANDING[lang].templates.next })).toBeVisible();
const slider = (page: Page, lang: Lang = 'uk') =>
  page.getByRole('list', { name: LANDING[lang].templates.list });
const form = (page: Page, lang: Lang = 'uk') =>
  page.getByRole('form', { name: LANDING[lang].templates.own.form });
const stored = (page: Page) => page.evaluate((key) => sessionStorage.getItem(key), STORED);

async function openCard(page: Page, lang: Lang = 'uk') {
  await page.goto(`/${lang}`);
  await hydrated(page, lang);
  await slider(page, lang).scrollIntoViewIfNeeded();
  // The own card is one step forward from the start.
  await page.getByRole('button', { name: LANDING[lang].templates.next }).click();
  await expect(form(page, lang)).toBeInViewport();
}

/** The card at the start edge, by geometry (same idea as landing-slider). */
const atEdge = (page: Page, lang: Lang = 'uk') =>
  slider(page, lang).evaluate((node) => {
    const start =
      node.getBoundingClientRect().left + parseFloat(getComputedStyle(node).scrollPaddingLeft);
    const items = [...node.children] as HTMLElement[];
    const gap = (item: Element) => item.getBoundingClientRect().left - start;
    const card = items.reduce((a, b) => (Math.abs(gap(b)) < Math.abs(gap(a)) ? b : a));
    return {
      off: Math.abs(gap(card)),
      real: !card.hasAttribute('data-copy'),
      design:
        card.querySelector('img')?.getAttribute('src') ??
        card.querySelector('figcaption')!.textContent!,
      moving: node.hasAttribute('data-gliding') || node.hasAttribute('data-dragging'),
    };
  });

async function resting(page: Page, lang: Lang = 'uk') {
  let last = '';
  await expect
    .poll(async () => {
      const edge = await atEdge(page, lang);
      last = edge.design;
      return edge.off <= 1 && edge.real && !edge.moving;
    })
    .toBe(true);
  await page.waitForTimeout(400);
  const edge = await atEdge(page, lang);
  expect(edge.off <= 1 && edge.real && edge.design === last).toBe(true);
  return last;
}

const designs = (page: Page, lang: Lang = 'uk') =>
  slider(page, lang)
    .getByRole('listitem')
    .evaluateAll((items) =>
      items.map(
        (item) =>
          item.querySelector('img')?.getAttribute('src') ??
          item.querySelector('figcaption')!.textContent!,
      ),
    );

const ownCardFitsWidth = (page: Page, lang: Lang = 'uk') =>
  slider(page, lang).evaluate(() => {
    const row = document.getElementById('invitation-cards');
    const item = row?.querySelector('li:has(form)');
    if (!item) return false;
    const { left, right } = item.getBoundingClientRect();
    return left >= -0.5 && right <= window.innerWidth + 0.5;
  });

test('typing on the card moves neither the row nor the cursor, and the seam keeps it', async ({
  newDesktop,
}) => {
  const { page } = await newDesktop();
  await openCard(page);
  const list = slider(page);
  await expect(list.locator('form')).toHaveCount(1);
  const first = form(page).getByLabel(own.first);
  await first.fill('Олена');
  const left = await list.evaluate((node) => node.scrollLeft);
  // Arrows inside a field are for its cursor.
  await first.press('ArrowLeft');
  await first.press('ArrowLeft');
  await first.press('Home');
  await page.waitForTimeout(400);
  expect(await list.evaluate((node) => node.scrollLeft)).toBe(left);
  // Round once with the buttons: the field keeps its focus and value, the copies show the same.
  for (let i = 0; i < 9; i += 1) {
    await page.getByRole('button', { name: uk.templates.next }).click();
  }
  await first.focus();
  // Home and End do not move the cursor in a field on macOS; the arrows do everywhere.
  for (let i = 0; i < 'Олена'.length; i += 1) await first.press('ArrowRight');
  await page.keyboard.type('-Марія');
  await expect(first).toHaveValue('Олена-Марія');
  const copies = await list
    .locator('li[data-copy] input')
    .evaluateAll((inputs) => inputs.map((input) => (input as HTMLInputElement).value));
  expect(copies.filter((value) => value === 'Олена-Марія').length).toBeGreaterThan(0);
  // Only the real card can take the focus.
  await expect(list.locator('li[data-copy] form, li[data-copy] [name]')).toHaveCount(0);
  await expect(
    list.locator('[aria-hidden="true"]').filter({ hasText: 'Олена-Марія' }),
  ).not.toHaveCount(0);
});

test('the card leads through sign-up into a filled wizard, with no name in any address', async ({
  newDesktop,
}) => {
  const { page } = await newDesktop();
  const addresses: string[] = [];
  page.on('request', (request) => addresses.push(request.url()));
  await openCard(page);
  await form(page).getByLabel(own.first).fill('Олена');
  await form(page).getByLabel(own.second).fill('Тарас');
  await form(page).getByLabel(own.date).fill(kyivDate(200));
  await form(page).getByRole('button', { name: own.action }).click();
  await page.waitForURL(/\/register\?/);
  expect(new URL(page.url()).searchParams.get('new')).toBe('1');
  expect(new URL(page.url()).searchParams.get('role')).toBe('couple');
  await expect(page.getByRole('link', { name: 'Увійти' })).toHaveAttribute(
    'href',
    '/login?next=/app/new',
  );

  await page.getByLabel('Ваше ім’я').fill('Олена');
  await page.getByLabel('E-mail').fill(email('own-card'));
  await page.getByLabel('Пароль', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'Створити обліковий запис' }).click();
  await page.waitForURL(/\/app\/new$/);
  await expect(page.getByLabel('Місто')).toBeVisible();
  await page.getByRole('button', { name: 'Назад' }).click();
  await page.getByRole('button', { name: 'Назад' }).click();
  await expect(page.getByLabel('Перше ім’я')).toHaveValue('Олена');
  await expect(page.getByLabel('Друге ім’я')).toHaveValue('Тарас');
  expect(await stored(page)).toBeNull();
  for (const address of addresses) {
    expect(decodeURIComponent(address)).not.toMatch(/Олена|Тарас/);
  }
});

test('a signed-in couple goes from the card straight to creating', async ({ newDesktop }) => {
  const { context, page } = await newDesktop();
  await register(context, { email: email('own-card-in'), name: 'Олена' });
  await openCard(page);
  await form(page).getByLabel(own.first).fill('Олена');
  await form(page).getByRole('button', { name: own.action }).click();
  await page.waitForURL(/\/app\/new$/);
  await expect(page.getByLabel('Перше ім’я')).toHaveValue('Олена');
  expect(await stored(page)).toBeNull();
});

test('an empty card still leads to sign-up and stores nothing', async ({ newDesktop }) => {
  const { page } = await newDesktop();
  await openCard(page);
  await form(page).getByRole('button', { name: own.action }).click();
  await page.waitForURL(/\/register\?/);
  expect(await stored(page)).toBeNull();
});

test('without JavaScript the card is a plain way to sign up', async ({ newDesktop }) => {
  const { page } = await newDesktop({ javaScriptEnabled: false });
  await page.goto('/uk');
  await expect(slider(page).locator('li')).toHaveCount(9);
  await form(page).getByLabel(own.first).fill('Олена');
  await form(page).getByRole('button', { name: own.action }).click();
  await page.waitForURL(/\/register\?role=couple&new=1$/);
});

const NAMES: [string, string][] = [
  ['', ''],
  ['Соломія', 'Остап'],
  ['Анна Марія Вікторія Іваненко', 'Остап'],
  ['Олександра-Вікторія Нечуй-Левицька', 'Максиміліан-Олександр Костянтинопольський'],
];

/** Fills the card and measures it: each name whole and inside, the whole preview unclipped. */
async function measure(page: Page, lang: Lang, [first, second]: [string, string]) {
  const words = LANDING[lang].templates.own;
  await form(page, lang).getByLabel(words.first).fill(first);
  await form(page, lang).getByLabel(words.second).fill(second);
  const layout = await form(page, lang).evaluate(
    (card, shown) => {
      const preview = card.querySelector('[aria-hidden="true"]')!;
      const inside = (inner: DOMRect, outer: DOMRect) =>
        inner.left >= outer.left - 0.5 &&
        inner.right <= outer.right + 0.5 &&
        inner.top >= outer.top - 0.5 &&
        inner.bottom <= outer.bottom + 0.5;
      const box = preview.getBoundingClientRect();
      const names = [...preview.querySelectorAll('p')]
        .filter((p) => shown.includes(p.textContent ?? ''))
        .map((p) => ({
          height: p.clientHeight,
          whole: p.scrollHeight <= p.clientHeight + 1,
          inside: inside(p.getBoundingClientRect(), box),
        }));
      const branch = preview.querySelector('svg');
      const drawn = branch && getComputedStyle(branch).display !== 'none';
      return {
        names,
        previewWhole: preview.scrollHeight <= preview.clientHeight + 1,
        branchInside:
          !drawn || inside(branch.getBoundingClientRect(), card.getBoundingClientRect()),
      };
    },
    [first || words.name, second || words.name],
  );
  // An empty card shows the same short word twice.
  expect(layout.names).toHaveLength(2);
  for (const name of layout.names) {
    expect(name.height).toBeGreaterThan(0);
    expect(name).toMatchObject({ whole: true, inside: true });
  }
  expect(layout.previewWhole).toBe(true);
  expect(layout.branchInside).toBe(true);
}

for (const size of ['newPhone', 'newDesktop'] as const) {
  test(`on ${size === 'newPhone' ? 'a phone' : 'a desktop'} both names show whole on the card`, async ({
    newPhone,
    newDesktop,
  }) => {
    const { page } = await (size === 'newPhone' ? newPhone : newDesktop)();
    await openCard(page);
    for (const names of NAMES) await measure(page, 'uk', names);
  });
}

// The longest placeholders are Polish and English; the narrowest phone shows them whole.
for (const lang of ['pl', 'en'] as const) {
  test(`an empty card fits a 320 px phone in /${lang}`, async ({ newPhone }) => {
    const { page } = await newPhone({ viewport: { width: 320, height: 640 } });
    await openCard(page, lang);
    await measure(page, lang, ['', '']);
  });
}

for (const lang of ['uk', 'pl', 'en'] as const) {
  test(`on a phone one step forward shows the whole own card in /${lang}`, async ({ newPhone }) => {
    const { page } = await newPhone();
    await page.goto(`/${lang}`);
    await hydrated(page, lang);
    await slider(page, lang).scrollIntoViewIfNeeded();
    await page.getByRole('button', { name: LANDING[lang].templates.next }).click();
    expect(await resting(page, lang)).toBe(LANDING[lang].templates.own.title);
    expect(await ownCardFitsWidth(page, lang)).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
  });
}

const TYPED: Record<Lang, string> = { uk: 'Олена', pl: 'Anna', en: 'Jane' };

for (const lang of ['uk', 'pl', 'en'] as const) {
  test(`on a desktop a full circle through the row keeps the typed name in /${lang}`, async ({
    newDesktop,
  }) => {
    const { page } = await newDesktop();
    const words = LANDING[lang].templates;
    await page.goto(`/${lang}`);
    await hydrated(page, lang);
    const list = slider(page, lang);
    await list.scrollIntoViewIfNeeded();
    const all = await designs(page, lang);
    expect(all).toHaveLength(9);
    await page.getByRole('button', { name: words.next }).click();
    expect(await resting(page, lang)).toBe(all[1]);
    const first = form(page, lang).getByLabel(words.own.first);
    const typed = TYPED[lang];
    await first.fill(typed);
    const next = page.getByRole('button', { name: words.next });
    const prev = page.getByRole('button', { name: words.prev });
    let index = 1;
    for (let step = 0; step < 9; step += 1) {
      await next.click();
      index = (index + 1) % all.length;
      expect(await resting(page, lang)).toBe(all[index]);
    }
    for (let step = 0; step < 9; step += 1) {
      await prev.click();
      index = (index - 1 + all.length) % all.length;
      expect(await resting(page, lang)).toBe(all[index]);
    }
    await expect(first).toHaveValue(typed);
    await expect(list.locator('form')).toHaveCount(1);
    await expect(list.locator('li[data-copy] form, li[data-copy] [name]')).toHaveCount(0);
  });
}
