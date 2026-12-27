import type { Locator, Page } from '@playwright/test';
import { verifyEmail } from './support/account.js';
import { register } from './support/api.js';
import { email, kyivDate } from './support/env.js';
import { choose, expect, test } from './support/test.js';

interface Placed {
  id: string;
  x: number;
  y: number;
}

const ready = (page: Page) =>
  expect(page.locator('[data-testid="floor-canvas"][data-ready="true"]')).toHaveCount(1);
const saved = (page: Page) =>
  expect(page.getByTestId('save-status').filter({ visible: true }).first()).toHaveAttribute(
    'data-state',
    'saved',
  );

async function openShape(page: Page) {
  await page.getByRole('button', { name: 'Форма залу', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Форма залу' });
  await expect(dialog).toBeVisible();
  return dialog;
}

test('the hall gets a cut corner and an alcove, and every view draws them', async ({
  newDesktop,
}) => {
  const { context, page } = await newDesktop();
  const couple = { email: email('hall-shape'), name: 'Олена' };
  const api = await register(context, couple);
  await verifyEmail(page, couple.email);
  const wedding = await api('POST', '/weddings', {
    partner1Name: couple.name,
    partner2Name: 'Тарас',
    date: kyivDate(200),
    city: 'Львів',
    locales: ['uk'],
    defaultLocale: 'uk',
    events: [{ kind: 'banquet', startTime: '17:00' }],
  });
  const { events } = await api('GET', `/weddings/${wedding.id}/events`);
  const floor = `/weddings/${wedding.id}/events/${events[0].id}/floor`;
  // 16 × 12 m: a click cuts 3 × 3 m, and the first table, chairs and all, stands in that corner.
  await api('PUT', floor, { widthCm: 1600, heightCm: 1200, gridCm: 20 });
  for (const [i, [x, y]] of [
    [160, 160],
    [800, 600],
  ].entries()) {
    await api('POST', `${floor}/elements`, { type: 'round', x, y, tableLabel: `${i + 1}` });
  }
  const stored = async () => {
    const body = await api('GET', floor);
    return { parts: body.plan.parts as unknown[], elements: body.elements as Placed[] };
  };
  const cutRow = (scope: Page | Locator) =>
    scope.getByRole('group', { name: 'Зрізаний верхній лівий кут' });
  const url = `/app/w/${wedding.id}/seating`;

  await page.goto(url);
  await ready(page);

  await test.step('a corner button cuts the corner and lists it', async () => {
    const dialog = await openShape(page);
    await expect(dialog.getByText('За стіною:')).toBeHidden();
    await dialog.getByRole('button', { name: 'Зрізати верхній лівий кут' }).click();
    await expect(cutRow(dialog)).toBeVisible();
    // The new row takes the focus, so its size can be typed at once.
    await expect(cutRow(dialog).getByRole('textbox').first()).toBeFocused();
    // The cut corner's button now says why it adds nothing.
    await expect(
      dialog.getByRole('button', { name: 'Уже зрізано: верхній лівий кут' }),
    ).toBeDisabled();
    await expect(dialog.getByText('За стіною: 1 стіл')).toBeVisible();
    await saved(page);
    expect((await stored()).parts).toEqual([{ kind: 'cut', corner: 'nw', w: 300, h: 300 }]);
    await dialog.getByRole('button', { name: 'Готово' }).click();
  });

  await test.step('undo takes the cut away, redo brings it back', async () => {
    await page.getByRole('button', { name: 'Скасувати дію' }).click();
    await saved(page);
    await expect.poll(async () => (await stored()).parts).toEqual([]);
    await page.getByRole('button', { name: 'Повторити дію' }).click();
    await saved(page);
    await expect.poll(async () => (await stored()).parts).toHaveLength(1);
  });

  await test.step('after a reload the cut is still there, and the table in it is outside', async () => {
    await page.reload();
    await ready(page);
    const dialog = await openShape(page);
    await expect(cutRow(dialog)).toBeVisible();
    await dialog.getByRole('button', { name: 'Готово' }).click();
    await page.getByRole('button', { name: 'Столи списком' }).click();
    await expect(page.getByTestId('table-list').getByText('За стіною')).toHaveCount(1);
    await page.getByRole('button', { name: 'Показати план' }).click();
    await ready(page);
  });

  await test.step('an alcove on the left wall moves no table', async () => {
    const before = (await stored()).elements.map(({ id, x, y }) => ({ id, x, y }));
    const dialog = await openShape(page);
    await dialog.getByRole('button', { name: 'Додати нішу: ліва стіна, посередині' }).click();
    await expect(dialog.getByRole('group', { name: 'Ніша: ліва стіна' })).toBeVisible();
    await saved(page);
    const after = await stored();
    expect(after.parts).toEqual([
      { kind: 'cut', corner: 'nw', w: 300, h: 300 },
      { kind: 'annex', side: 'left', offset: 570, length: 360, depth: 300 },
    ]);
    const moved = after.elements.map(({ id, x, y }) => ({ id, x, y }));
    expect(moved.sort((a, b) => a.id.localeCompare(b.id))).toEqual(
      before.sort((a, b) => a.id.localeCompare(b.id)),
    );
    await dialog.getByRole('button', { name: 'Готово' }).click();
  });

  await test.step('the print preview draws the walls of the shape', async () => {
    await page.goto(`/app/w/${wedding.id}/print`);
    const main = page.getByRole('main');
    await expect(main.getByRole('heading', { name: 'Друк', level: 1 })).toBeVisible();
    await choose(main.getByRole('radio', { name: /^План зали/ }));
    const wall = main.locator('path[data-role="wall"]').first();
    await expect(wall).toBeVisible();
    // A plain room has four corners; the cut adds two and the alcove four.
    const corners = ((await wall.getAttribute('d')) ?? '').split('L').length;
    expect(corners).toBe(10);
  });
});
