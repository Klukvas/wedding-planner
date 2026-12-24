import type { Page, Route } from '@playwright/test';
import { acceptInvitation, verifyEmail } from './support/account.js';
import { apiFor, register, type Api } from './support/api.js';
import { email, kyivDate } from './support/env.js';
import { expect, test } from './support/test.js';
import type { Client } from './support/test.js';

const EDITS = 100;
const START = [400, 800, 1200];

interface Element {
  id: string;
  x: number;
  tableLabel: string;
  revision: number;
}

/** A wedding with three tables that both partners may edit, each in their own browser. */
async function twoEditors(newDesktop: () => Promise<Client>) {
  const one = await newDesktop();
  const two = await newDesktop();
  const first = { email: email('partner-one'), name: 'Олена' };
  const second = { email: email('partner-two'), name: 'Тарас' };
  const api = await register(one.context, first);
  await verifyEmail(one.page, first.email);
  const wedding = await api('POST', '/weddings', {
    partner1Name: first.name,
    partner2Name: second.name,
    date: kyivDate(200),
    city: 'Львів',
    locales: ['uk'],
    defaultLocale: 'uk',
    events: [{ kind: 'banquet', startTime: '17:00' }],
  });
  const { events } = await api('GET', `/weddings/${wedding.id}/events`);
  const floor = `/weddings/${wedding.id}/events/${events[0].id}/floor`;
  await api('PUT', floor, { widthCm: 1600, heightCm: 1000, gridCm: 20 });
  for (const [i, x] of START.entries()) {
    await api('POST', `${floor}/elements`, { type: 'round', x, y: 500, tableLabel: `${i + 1}` });
  }

  await one.page.goto(`/app/w/${wedding.id}/settings/access`);
  await one.page.waitForLoadState('networkidle');
  await one.page.getByLabel('E-mail партнера').fill(second.email);
  await one.page.getByRole('button', { name: 'Запросити партнера' }).click();
  await acceptInvitation(two.page, second);

  const elements = async () => {
    const { elements } = await api('GET', floor);
    return (elements as Element[]).sort((a, b) => a.x - b.x);
  };
  return {
    one,
    two,
    apis: [api, apiFor(two.context)] as const,
    floor,
    url: `/app/w/${wedding.id}/seating`,
    elements,
  };
}

/** Moves a table one centimetre right `EDITS` times, taking the other's version on refusal. */
async function nudge(api: Api, floor: string, from: Element) {
  let element = from;
  let refused = 0;
  for (let done = 0; done < EDITS;) {
    const response = await api.send(
      'PATCH',
      `${floor}/elements/${element.id}`,
      { x: element.x + 1 },
      { 'if-match': String(element.revision) },
    );
    const body = await response.json();
    if (response.status() === 409) {
      expect(body.error.code).toBe('stale_version');
      element = body.error.details.element;
      refused += 1;
      continue;
    }
    expect(response.status(), JSON.stringify(body)).toBe(200);
    element = body.element;
    done += 1;
  }
  return refused;
}

test('two editors lose no edit, and only the shared table conflicts', async ({ newDesktop }) => {
  const { apis, floor, elements } = await twoEditors(newDesktop);
  const [own1, own2, shared] = await elements();

  const [refused1, refused2, sharedRefused1, sharedRefused2] = await Promise.all([
    nudge(apis[0], floor, own1!),
    nudge(apis[1], floor, own2!),
    nudge(apis[0], floor, shared!),
    nudge(apis[1], floor, shared!),
  ]);

  expect([refused1, refused2]).toEqual([0, 0]);
  // Both start from the same revision, so at least one of the first two writes is refused.
  expect(sharedRefused1 + sharedRefused2).toBeGreaterThan(0);
  // Every accepted edit added one centimetre: an overwritten one would be missing here.
  expect((await elements()).map((e) => e.x)).toEqual([
    START[0]! + EDITS,
    START[1]! + EDITS,
    START[2]! + 2 * EDITS,
  ]);
});

const ready = (page: Page) =>
  expect(page.locator('[data-testid="floor-canvas"][data-ready="true"]')).toHaveCount(1);
const saved = (page: Page) =>
  expect(page.getByTestId('save-status').filter({ visible: true }).first()).toHaveAttribute(
    'data-state',
    'saved',
  );

/** Selects the table at x cm, as a click on the plan, and returns its number field. */
async function select(page: Page, x: number) {
  const plan = page.getByRole('application', { name: 'План залу' });
  const [scale, left, top] = (await plan.getAttribute('data-view'))!.split(',').map(Number);
  await plan.click({ position: { x: left! + x * scale!, y: top! + 500 * scale! } });
  return page.getByRole('textbox', { name: 'Номер стола' });
}

async function rename(page: Page, x: number, label: string) {
  const field = await select(page, x);
  await field.fill(label);
  await field.press('Enter');
}

test('two browsers see each other’s tables and are told about a shared one', async ({
  newDesktop,
}) => {
  const { one, two, url, elements } = await twoEditors(newDesktop);
  for (const { page } of [one, two]) {
    await page.goto(url);
    await ready(page);
  }
  const conflict = (page: Page) => page.getByText(/оновлено партнером/);

  await test.step('different tables: both changes arrive, nobody is warned', async () => {
    await Promise.all([rename(one.page, START[0]!, '11'), rename(two.page, START[1]!, '22')]);
    for (const { page } of [one, two]) {
      await saved(page);
      await page.getByRole('button', { name: 'Столи списком' }).click();
      for (const name of ['Стіл 11', 'Стіл 22', 'Стіл 3']) {
        await expect(page.getByRole('heading', { name, exact: true })).toBeVisible();
      }
      await expect(conflict(page)).toBeHidden();
      await page.getByRole('button', { name: 'Показати план' }).click();
    }
    expect((await elements()).map((e) => e.tableLabel)).toEqual(['11', '22', '3']);
  });

  await test.step('the controls belong to the table just pressed, from the press on', async () => {
    const { page } = one;
    await select(page, START[0]!);
    await expect(page.getByRole('textbox', { name: 'Номер стола' })).toHaveValue('11');
    // Looked at right behind the press: a moment later any click would already be too late.
    const shown = page.evaluate(
      () =>
        new Promise<string | undefined>((resolve) => {
          const read = () =>
            [...document.querySelectorAll<HTMLInputElement>('[data-testid="context-bar"] input')]
              .map((input) => input.value)
              .find((value) => value === '11' || value === '22');
          window.addEventListener('pointerdown', () => queueMicrotask(() => resolve(read())), {
            once: true,
          });
        }),
    );
    await select(page, START[1]!);
    expect(await shown).toBe('22');
  });

  await test.step('the same table: the second writer is warned and keeps the first', async () => {
    // The second browser hears nothing until it has made its own change.
    const held: Route[] = [];
    await two.page.route(/\/floor\/changes/, (route) => {
      held.push(route);
    });
    await expect.poll(() => held.length).toBeGreaterThan(0);

    await rename(one.page, START[2]!, '31');
    await expect.poll(async () => (await elements())[2]!.tableLabel).toBe('31');
    await rename(two.page, START[2]!, '32');

    await expect(two.page.getByText('Стіл 31 оновлено партнером').first()).toBeVisible();
    await expect(two.page.getByRole('textbox', { name: 'Номер стола' })).toHaveValue('31');
    await expect(conflict(one.page)).toBeHidden();
    expect((await elements()).map((e) => e.tableLabel)).toEqual(['11', '22', '31']);
    await two.page.unrouteAll({ behavior: 'ignoreErrors' });
  });
});
