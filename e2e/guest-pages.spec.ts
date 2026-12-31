/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
import { createRequire } from 'node:module';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { TEMPLATE_KEYS, type TemplateKey } from '../packages/core/src/contracts/site.js';
import { TEMPLATE_THEMES } from '../packages/core/src/site/templates.js';
import { verifyEmail } from './support/account.js';
import { register, type Api } from './support/api.js';
import { BASE_URL, email, kyivDate } from './support/env.js';
import { expect, test, tick } from './support/test.js';
import type { Client } from './support/test.js';

const sharp = createRequire(join(process.cwd(), 'apps/api/package.json'))('sharp') as (input: {
  create: { width: number; height: number; channels: 3; background: string };
}) => { jpeg(): { toBuffer(): Promise<Buffer> } };

/** A published invitation of a wedding with three events, and one family holding its link. */
async function invitation(newDesktop: () => Promise<Client>) {
  const owner = await newDesktop();
  const account = { email: email('templates'), name: 'Олена' };
  const api = await register(owner.context, account);
  await verifyEmail(owner.page, account.email);
  const wedding = await api('POST', '/weddings', {
    partner1Name: 'Олена',
    partner2Name: 'Тарас',
    date: kyivDate(200),
    city: 'Львів',
    locales: ['uk'],
    defaultLocale: 'uk',
    events: [
      { kind: 'ceremony', startTime: '14:00' },
      { kind: 'banquet', startTime: '16:00' },
      { kind: 'afterparty', startTime: '22:00' },
    ],
  });
  const base = `/weddings/${wedding.id}`;
  const household = await api('POST', `${base}/households`, {
    name: 'Гостинні',
    guests: [
      { firstName: 'Марта', lastName: 'Гостинна' },
      { firstName: 'Остап', lastName: 'Гостинний' },
      { firstName: 'Єва', lastName: 'Гостинна', ageGroup: 'child' },
    ],
  });
  const { url } = await api('POST', `${base}/households/${household.id}/invite-link`);
  const style = (api: Api, patch: object) =>
    api('GET', `${base}/site`).then(({ version }) =>
      api('PATCH', `${base}/site`, { version, ...patch }),
    );
  await api('PUT', `${base}/site/publication`, { published: true });

  const guest = await newDesktop();
  await guest.page.goto(new URL(url).pathname);
  await guest.page.getByRole('link', { name: 'Торкніться, щоб відкрити' }).click();
  await guest.page.waitForURL(/\/g\/[^/]+$/);
  const path = new URL(guest.page.url()).pathname;
  return {
    owner,
    api,
    base,
    guest: guest.page,
    path,
    style: (patch: object) => style(api, patch),
    async photo(width: number, height: number) {
      const file = await sharp({
        create: { width, height, channels: 3, background: '#8a7a66' },
      })
        .jpeg()
        .toBuffer();
      const csrf = (await owner.context.cookies()).find((c) => c.name.endsWith('wp_csrf'))!.value;
      const response = await owner.context.request.post(`${BASE_URL}/api/v1${base}/site/media`, {
        headers: { origin: BASE_URL, 'x-csrf-token': csrf },
        multipart: {
          target: 'hero',
          file: { name: 'hero.jpg', mimeType: 'image/jpeg', buffer: file },
        },
      });
      expect(response.ok(), await response.text()).toBe(true);
    },
  };
}

const SCREENS = [
  [320, 640],
  [768, 1024],
  [960, 600],
  [1024, 768],
  [1440, 900],
  [1920, 1080],
] as const;

/** Puts every day of a leap year on the poster and returns those that do not stay whole. */
const brokenDates = (page: Page) =>
  page.evaluate(() => {
    const block = document.querySelector('[data-part="card-date"]')!;
    const date = block.querySelector('[aria-hidden]')!;
    const was = date.textContent;
    const found: string[] = [];
    for (let day = 0; day < 366; day += 1) {
      const [, month, number] = new Date(Date.UTC(2028, 0, 1 + day)).toISOString().split(/[-T]/);
      date.textContent = `${number}.${month}`;
      const range = document.createRange();
      range.selectNodeContents(date);
      const lines = new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size;
      const text = range.getBoundingClientRect();
      const room = block.parentElement!.getBoundingClientRect();
      if (lines > 1 || text.left < room.left || text.right > room.right + 0.5) {
        found.push(date.textContent);
      }
    }
    date.textContent = was;
    return found;
  });

test('the poster keeps its date on one line, whatever the date and the screen', async ({
  newDesktop,
}) => {
  const site = await invitation(newDesktop);
  const { guest } = site;
  await site.style({ templateKey: 'poster' });
  for (const photo of [null, [900, 1350], [1600, 1067]] as const) {
    if (photo) await site.photo(photo[0], photo[1]);
    for (const fontPair of [3, 9]) {
      await site.style({ tokens: { fontPair } });
      await guest.goto(site.path);
      await guest.evaluate(() => document.fonts.ready);
      for (const [width, height] of SCREENS) {
        await guest.setViewportSize({ width, height });
        const label = `${photo ?? 'no photo'}, pair ${fontPair}, ${width}x${height}`;
        expect(await brokenDates(guest), label).toEqual([]);
      }
    }
  }
});

/**
 * The couples a wrong fitted width splits first: the widest names, the longest, and those the
 * italic faces draw widest, each as the first name and as the second.
 */
const HARD_COUPLES = [
  ['Ян', 'Віолетта'],
  ['Наталія', 'Ян'],
  ['Ян', 'Дмитро'],
  ['Максиміліан', 'Мирослава'],
  ['Добровольський', 'Ян'],
  ['Jan', 'Wojciechowski'],
  ['Małgorzata', 'Przemysław'],
  ['Олександра Григоренко', 'Христина Коваленко-Білозерська'],
] as const;

const NAME_SCREENS = [
  [320, 844],
  [360, 844],
  [390, 844],
  [430, 932],
  [768, 1024],
  [1024, 1000],
  [1440, 900],
] as const;

/** Words of the card's names that stand on two lines, or reach over the card's edge. */
const splitNames = (page: Page, names: readonly string[]) =>
  page.evaluate((names) => {
    const heading = document.querySelector('[data-part=stage] h1')!;
    const card = heading.closest('article')!.getBoundingClientRect();
    const walker = document.createTreeWalker(heading, NodeFilter.SHOW_TEXT);
    const found: string[] = [];
    let seen = 0;
    while (walker.nextNode()) {
      const node = walker.currentNode as Text;
      if (!names.includes(node.data)) continue;
      seen += 1;
      // A space or a hyphen is where a name may be broken; nothing else is.
      for (const word of node.data.matchAll(/[^\s-]+-?/g)) {
        const range = document.createRange();
        range.setStart(node, word.index);
        range.setEnd(node, word.index + word[0].length);
        const boxes = [...range.getClientRects()].filter((box) => box.width > 1);
        const lines = new Set(boxes.map((box) => Math.round(box.top))).size;
        const out = boxes.some((box) => box.left < card.left - 0.5 || box.right > card.right + 0.5);
        if (lines !== 1 || out) found.push(word[0]);
      }
    }
    if (seen !== names.length) found.push(`only ${seen} names found`);
    return found;
  }, names);

test('no template splits a name inside a word', async ({ newDesktop }) => {
  test.setTimeout(600_000);
  const site = await invitation(newDesktop);
  const { guest } = site;
  const found: string[] = [];
  const sweep = async (label: string) => {
    for (const couple of HARD_COUPLES) {
      await site.api('PATCH', `${site.base}/settings`, {
        partner1Name: couple[0],
        partner2Name: couple[1],
      });
      await guest.goto(site.path);
      await guest.evaluate(() => document.fonts.ready);
      for (const [width, height] of NAME_SCREENS) {
        await guest.setViewportSize({ width, height });
        const split = await splitNames(guest, couple);
        if (split.length) found.push(`${label}, ${width}px: ${split.join(', ')}`);
      }
    }
  };
  for (const templateKey of TEMPLATE_KEYS) {
    for (const fontPair of TEMPLATE_THEMES[templateKey].fontPairs) {
      await site.style({ templateKey, tokens: { fontPair } });
      await sweep(`${templateKey} ${fontPair}`);
    }
  }
  await site.photo(900, 1350);
  for (const templateKey of ['poster', 'photo'] as const) {
    for (const fontPair of TEMPLATE_THEMES[templateKey].fontPairs) {
      await site.style({ templateKey, tokens: { fontPair } });
      await sweep(`${templateKey} ${fontPair} with a photo`);
    }
  }
  expect(found).toEqual([]);
});

/** What the focused control has of itself under the bar, if anything. */
const covered = (page: Page) =>
  page.evaluate(() => {
    const focused = document.activeElement;
    const bar = document.querySelector('form [data-send-bar]')!;
    if (!focused || focused === document.body || bar.contains(focused)) return null;
    const seen = focused.classList.contains('sr-only') ? focused.closest('label')! : focused;
    const box = seen.getBoundingClientRect();
    const under = bar.getBoundingClientRect();
    return box.bottom > under.top + 0.5 && box.top < under.bottom - 0.5
      ? `${seen.textContent?.trim().slice(0, 30) || seen.tagName}: ${Math.round(box.bottom - under.top)}px`
      : null;
  });

/** Walks the whole form with Tab and back with Shift+Tab. */
async function tabThrough(page: Page) {
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.locator('form h1').click();
  const found: string[] = [];
  for (const key of ['Tab', 'Shift+Tab']) {
    for (let step = 0; step < 60; step += 1) {
      await page.keyboard.press(key);
      const hidden = await covered(page);
      if (hidden) found.push(`${key} ${hidden}`);
      const end = await page.evaluate(
        (back) =>
          back
            ? !document.activeElement?.closest('form')
            : document.activeElement?.getAttribute('type') === 'submit',
        key !== 'Tab',
      );
      if (end) break;
    }
    if (key === 'Tab') await page.locator('form button[type=submit]').focus();
  }
  return found;
}

test('the sticky bar of the answer form never covers what the keyboard has focused', async ({
  newDesktop,
}) => {
  const site = await invitation(newDesktop);
  const { guest } = site;
  for (const [width, height] of [
    [320, 568],
    [390, 660],
    [768, 700],
    [1280, 640],
  ] as const) {
    await guest.setViewportSize({ width, height });
    await guest.goto(`${site.path}/rsvp`);
    await guest.waitForLoadState('networkidle');
    expect(await tabThrough(guest), `${width}px`).toEqual([]);
    // Sent with nothing answered: the message makes the bar several times taller.
    await guest.locator('form button[type=submit]').click();
    await expect(guest.locator('form [role=alert]')).not.toBeEmpty();
    expect(await tabThrough(guest), `${width}px with a message`).toEqual([]);
  }
});

test('the send bar stays put under a pointer: after a list and after typing', async ({
  newDesktop,
}) => {
  const site = await invitation(newDesktop);
  const { guest } = site;
  await guest.setViewportSize({ width: 390, height: 660 });
  await guest.goto(`${site.path}/rsvp`);
  await guest.waitForLoadState('networkidle');
  const send = guest.locator('form button[type=submit]');
  const bar = guest.locator('form [data-send-bar]');
  const message = guest.getByRole('textbox', { name: /Кілька слів/ });
  const position = () => bar.evaluate((element) => getComputedStyle(element).position);

  await test.step('choosing from a list with the pointer leaves it in sight', async () => {
    const age = guest.locator('form select').last();
    // Well clear of the bar, and far enough from the end of the form for the bar to be stuck.
    await age.evaluate((e) => e.scrollIntoView({ block: 'center' }));
    await age.click();
    await age.selectOption('teen');
    await expect(send).toBeInViewport({ ratio: 1 });
  });

  // Latin letters: only they are typed with key events, which is what moves the bar.
  await test.step('typing sends the bar to the end of the form', async () => {
    await message.click();
    await message.pressSequentially('Thank you');
    expect(await position()).toBe('static');
    // In its own place after the last field, no longer over the edge of the window.
    const field = (await message.boundingBox())!;
    expect((await bar.boundingBox())!.y).toBeGreaterThanOrEqual(field.y + field.height);
  });

  await test.step('it stays there while it would cover the field being typed in', async () => {
    await message.evaluate((e) =>
      window.scrollBy(0, e.getBoundingClientRect().bottom - window.innerHeight + 4),
    );
    await expect.poll(position).toBe('static');
    await expect(message).toBeInViewport({ ratio: 1 });
  });

  await test.step('scrolling on brings it back without a tap', async () => {
    await guest.evaluate(() => window.scrollTo(0, 0));
    await expect.poll(position).toBe('sticky');
    await expect(send).toBeInViewport({ ratio: 1 });
  });

  await test.step('a press on the lower edge of the moved bar is not lost', async () => {
    await message.click();
    await message.pressSequentially('!');
    // The button's last pixels are the window's last: whatever moves it now loses the click.
    await send.evaluate(async (button) => {
      window.scrollBy(0, button.getBoundingClientRect().bottom - window.innerHeight + 1);
      // The scroll event comes with the next frame, and brings the bar back.
      await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
    });
    // A key after the scroll, so that the bar is the moved one when it is pressed.
    await guest.keyboard.press('Shift');
    expect(await position()).toBe('static');
    const box = (await send.boundingBox())!;
    await guest.mouse.click(box.x + box.width / 2, box.y + box.height - 4);
    await expect(guest.locator('form [role=alert]')).not.toBeEmpty();
  });
});

test('nothing done to the answer form before it is ready is lost or shown wrongly', async ({
  newDesktop,
}) => {
  const site = await invitation(newDesktop);
  const { guest } = site;
  await guest.setViewportSize({ width: 390, height: 844 });
  const form = guest.locator('form');
  const answer = (name: 'Буде' | 'Не буде') => form.getByRole('radio', { name }).first();
  const message = guest.getByRole('textbox', { name: /Кілька слів/ });
  const transfer = guest.getByRole('checkbox', { name: /рансфер/ });
  const send = guest.locator('form button[type=submit]');
  const shown = async () => ({
    attending: await answer('Буде').isChecked(),
    declined: await answer('Не буде').isChecked(),
    message: await message.inputValue(),
    transfer: await transfer.isChecked(),
  });

  // An answer is on file already, so an early change would have something to contradict it.
  await guest.goto(`${site.path}/rsvp`);
  await answer('Буде').locator('xpath=..').click();
  await send.click();
  await expect(guest.getByRole('button', { name: 'Змінити відповідь' })).toBeVisible();

  /** Opens the form as on a slow connection; returns how to let its scripts arrive. */
  const openHeld = async () => {
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    await guest.route(/\.js(\?|$)/, async (route) => {
      await held;
      await route.continue();
    });
    await guest.goto(`${site.path}/rsvp`, { waitUntil: 'commit' });
    await expect(send).toBeVisible();
    return async () => {
      release();
      await guest.waitForLoadState('networkidle');
      await guest.unroute(/\.js(\?|$)/);
    };
  };
  /** Does what a finger does; a control that takes nothing yet is left alone. */
  const early = async () => {
    await answer('Не буде').locator('xpath=..').click({ force: true });
    await transfer.locator('xpath=ancestor::label').click({ force: true });
    await message.click({ force: true });
    await guest.keyboard.type('Early words');
  };

  await test.step('what the screen shows is what gets sent', async () => {
    const release = await openHeld();
    await early();
    await release();
    await expect(send).toBeEnabled();
    const screen = await shown();
    // A change made now, so that the request differs from the answer on file.
    await message.fill(`${screen.message} Now`);
    const request = guest.waitForRequest((r) => r.method() === 'PUT');
    await send.click();
    const body = (await request).postDataJSON();
    const marta = body.guests[0];
    expect({
      attending: marta.responses[0].status === 'attending',
      declined: marta.responses[0].status === 'declined',
      message: body.message,
      transfer: marta.needsTransfer,
    }).toEqual({ ...screen, message: `${screen.message} Now`.trim() });
  });

  await test.step('pressing send early neither reloads nor empties the page', async () => {
    const release = await openHeld();
    await early();
    const loads: string[] = [];
    guest.on('request', (r) => r.isNavigationRequest() && loads.push(r.url()));
    await send.click({ force: true });
    // The button says why nothing happens, and only once a fast connection would be done.
    await expect(guest.getByRole('button', { name: /ще завантажується/ })).toBeVisible();
    await expect(send).toBeDisabled();
    expect(loads).toEqual([]);
    await release();
    await expect(send).toBeEnabled();
    await expect(send).toHaveText(/Надіслати|Змінити|Зберегти/);
  });
});

/** Text under 4.5:1 and field edges under 3:1, against what is actually painted behind them. */
const faint = (page: Page) =>
  page.evaluate(() => {
    type Color = [number, number, number, number];
    const parse = (value: string): Color => {
      const parts = value.match(/-?[\d.]+(e-?\d+)?/g)!.map(Number);
      const scale = value.startsWith('color(') ? 255 : 1;
      return [parts[0]! * scale, parts[1]! * scale, parts[2]! * scale, parts[3] ?? 1];
    };
    const over = (top: Color, bottom: Color): Color => [
      ...([0, 1, 2].map((i) => top[i]! * top[3] + bottom[i]! * (1 - top[3])) as [
        number,
        number,
        number,
      ]),
      1,
    ];
    const behind = (element: Element | null): Color => {
      if (!element) return [255, 255, 255, 1];
      const own = parse(getComputedStyle(element).backgroundColor);
      return own[3] === 1 ? own : over(own, behind(element.parentElement));
    };
    const luminance = (color: Color) =>
      [0.2126, 0.7152, 0.0722].reduce((sum, weight, i) => {
        const c = color[i]! / 255;
        return sum + weight * (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
      }, 0);
    const ratio = (a: Color, b: Color) => {
      const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
      return (light! + 0.05) / (dark! + 0.05);
    };
    const found: string[] = [];
    for (const element of document.querySelectorAll('body *')) {
      const words = [...element.childNodes]
        .filter((n) => n.nodeType === Node.TEXT_NODE)
        .map((n) => n.textContent!.trim())
        .join('');
      const box = element.getBoundingClientRect();
      const visible = box.width > 1 && element.checkVisibility({ visibilityProperty: true });
      const field = element.matches('input[type=text], select, textarea, input[type=checkbox]');
      const pill = element.matches('label:has(> input[type=checkbox].sr-only)');
      if (!visible || element.closest('option')) continue;
      if ((field || pill) && !element.matches('[type=checkbox]:checked, :has(:checked)')) {
        const edge = behind(element.parentElement);
        const got = ratio(over(parse(getComputedStyle(element).borderTopColor), edge), edge);
        if (got < 3) found.push(`edge of ${element.tagName} ${got.toFixed(2)}`);
      }
      // One letter set as a blind emboss behind the text is a drawing, not words.
      if (!words || (words.length === 1 && element.closest('[aria-hidden]'))) continue;
      let alpha = 1;
      for (let at: Element | null = element; at; at = at.parentElement) {
        alpha *= Number(getComputedStyle(at).opacity);
      }
      const color = parse(getComputedStyle(element).color);
      const ground = behind(element);
      const got = ratio(over([color[0], color[1], color[2], color[3] * alpha], ground), ground);
      if (got < 4.5) found.push(`"${words.slice(0, 30)}" ${got.toFixed(2)}`);
    }
    return found;
  });

/** Opens what the form keeps folded, and brings out its error and its warning. */
async function everyState(page: Page) {
  await page.getByRole('button', { name: 'Надіслати відповідь' }).click();
  await expect(page.locator('form [role=alert]')).not.toBeEmpty();
  await page.getByRole('button', { name: /алергії/ }).click();
  await page.getByRole('textbox', { name: 'Марта', exact: true }).fill('горіхи');
  await page.getByRole('checkbox', { name: /Трансфер|трансфер/ }).check();
  await page.mouse.click(1, 1);
}

test('guest pages stay readable in every template and on a middle-toned paper', async ({
  newDesktop,
}) => {
  const site = await invitation(newDesktop);
  const { guest } = site;
  const middle = { paper: '#5a6b58', bg: '#5a6b58' };
  const cases: [TemplateKey, object][] = [
    ...TEMPLATE_KEYS.map((key): [TemplateKey, object] => [key, {}]),
    ['evening', middle],
    ['lemon', middle],
    ['lemon', { paper: '#6e2c1c', bg: '#6e2c1c', ink: '#f8ecdc', accent: '#f4d58f' }],
    ['photo', { paper: '#767676', bg: '#767676', ink: '#000000', accent: '#000000' }],
    // A page behind the card that differs from it: there the words lie on `bg`.
    ['olive', { paper: '#ffffff', bg: '#b0b0b0', ink: '#303030', accent: '#303030' }],
    ['photo', { paper: '#f7f6f1', bg: '#e3e8e8', ink: '#14272f', accent: '#1d5c74' }],
    ['lemon', { paper: '#f8f5f4', bg: '#b9aebd', ink: '#261f2b', accent: '#3d2a50' }],
  ];
  for (const [templateKey, tokens] of cases) {
    await site.style({ templateKey, tokens });
    const label = `${templateKey} ${JSON.stringify(tokens)}`;
    await guest.goto(site.path);
    await guest.evaluate(() => document.fonts.ready);
    expect(await faint(guest), `invitation, ${label}`).toEqual([]);
    await guest.goto(`${site.path}/rsvp`);
    await guest.waitForLoadState('networkidle');
    await everyState(guest);
    expect(await faint(guest), `answer form, ${label}`).toEqual([]);
  }

  // Once answered, the invitation says so on the same grounds.
  await guest.goto(`${site.path}/rsvp`);
  await guest.waitForLoadState('networkidle');
  for (const all of await guest.getByRole('button', { name: 'Усі будуть' }).all()) {
    await all.click();
  }
  await guest.getByRole('button', { name: 'Надіслати відповідь' }).click();
  await expect(guest.getByRole('button', { name: 'Змінити відповідь' })).toBeVisible();
  for (const [templateKey, tokens] of cases.slice(-4)) {
    await site.style({ templateKey, tokens });
    await guest.goto(site.path);
    await guest.evaluate(() => document.fonts.ready);
    expect(await faint(guest), `replied, ${templateKey} ${JSON.stringify(tokens)}`).toEqual([]);
  }
});

test('the offer to bring back the colours stays until it is used, closed or out of date', async ({
  newDesktop,
}) => {
  const site = await invitation(newDesktop);
  const { page } = site.owner;
  const mine = { accent: '#7a1f4b' };
  await site.style({ templateKey: 'olive', tokens: mine });
  const styled = async () => {
    const { templateKey, tokens } = await site.api('GET', `${site.base}/site`);
    return { templateKey, tokens };
  };
  const restore = page.getByRole('button', { name: 'Повернути як було' });
  const choose = (name: string) => page.getByText(name, { exact: true }).click();
  await page.clock.install();
  await page.goto(`/app${site.base.replace('/weddings', '/w')}/invitation`);
  await page.waitForLoadState('networkidle');

  await test.step('it is still there long after a toast would have gone', async () => {
    await choose('Лист');
    await expect(restore).toBeVisible();
    await page.clock.runFor(120_000);
    await expect(restore).toBeVisible();
    // In the page's flow, so nothing lies under it.
    expect(
      await restore.evaluate((button) => {
        for (let at: Element | null = button; at; at = at.parentElement) {
          if (['fixed', 'sticky'].includes(getComputedStyle(at).position)) return false;
        }
        return true;
      }),
    ).toBe(true);
  });

  await test.step('it survives a look at another template and still brings both back', async () => {
    await choose('Квиток');
    await restore.click();
    await expect(restore).toBeHidden();
    await expect(page.locator('input[name=template][value=olive]')).toBeFocused();
    await expect.poll(styled).toEqual({ templateKey: 'olive', tokens: mine });
  });

  await test.step('it can be closed', async () => {
    await choose('Лист');
    await page.getByRole('button', { name: 'Закрити' }).click();
    await expect(restore).toBeHidden();
    await expect(page.locator('input[name=template][value=letter]')).toBeFocused();
  });

  await test.step('it goes once the couple chooses colours of their own again', async () => {
    await page.getByRole('tab', { name: 'Стиль' }).click();
    await page.getByRole('tab', { name: 'Шаблон' }).click();
    await choose('Оливка');
    await site.style({ tokens: mine });
    await page.reload();
    // Until hydration swaps the streamed markup in, a hidden copy of the template list is in the
    // page too; the accessible tab panel is the one the couple sees and clicks.
    const panel = page.getByRole('tabpanel');
    await expect(panel).toHaveCount(1);
    await panel.getByText('Лист', { exact: true }).click();
    await expect(restore).toBeVisible();
    await page.getByRole('tab', { name: 'Стиль' }).click();
    await tick(page.getByRole('tabpanel').getByRole('radio').nth(1));
    await expect(restore).toBeHidden();
  });
});
