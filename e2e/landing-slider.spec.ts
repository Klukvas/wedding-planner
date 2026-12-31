import type { Page } from '@playwright/test';
import uk from '../messages/uk/landing.json' with { type: 'json' };
import { expect, test } from './support/test.js';

/**
 * The endless invitation slider on the home page: after the last design comes the first, with no
 * jump, blank or empty picture at the seam, and copies of the cards that nobody else can see.
 */

/** The slider shows its buttons once the page script has run: the sign that it is hydrated. */
const hydrated = (page: Page) =>
  expect(page.getByRole('button', { name: uk.templates.next })).toBeVisible();

const slider = (page: Page) => page.getByRole('list', { name: uk.templates.list });

/**
 * The card at the start edge, read by geometry (copies are inert, so not by hit testing): how
 * far it is from the edge, whether it is a real card, and which design it shows.
 */
const atEdge = (page: Page) =>
  slider(page).evaluate((node) => {
    const start =
      node.getBoundingClientRect().left + parseFloat(getComputedStyle(node).scrollPaddingLeft);
    const items = [...node.children] as HTMLElement[];
    const gap = (item: Element) => item.getBoundingClientRect().left - start;
    const card = items.reduce((a, b) => (Math.abs(gap(b)) < Math.abs(gap(a)) ? b : a));
    return {
      off: Math.abs(gap(card)),
      real: !card.hasAttribute('data-copy'),
      // A design by its picture; the own card has none and goes by its caption.
      design:
        card.querySelector('img')?.getAttribute('src') ??
        card.querySelector('figcaption')!.textContent!,
      moving: node.hasAttribute('data-gliding') || node.hasAttribute('data-dragging'),
    };
  });

/** At rest the row sits on a card of the real set; returns the design shown there. */
async function resting(page: Page) {
  let last = '';
  await expect
    .poll(async () => {
      const edge = await atEdge(page);
      last = edge.design;
      return edge.off <= 1 && edge.real && !edge.moving;
    })
    .toBe(true);
  // The row rests a little after the last scroll; it must not move on from there.
  await page.waitForTimeout(400);
  const edge = await atEdge(page);
  expect(edge.off <= 1 && edge.real && edge.design === last).toBe(true);
  return last;
}

/** The design of every real card, in order. */
const designs = (page: Page) =>
  slider(page)
    .getByRole('listitem')
    .evaluateAll((items) =>
      items.map(
        (item) =>
          item.querySelector('img')?.getAttribute('src') ??
          item.querySelector('figcaption')!.textContent!,
      ),
    );

/** Watches every frame: no blank stretch in the row and every picture in view complete. */
const watch = (page: Page) =>
  slider(page).evaluate((node) => {
    const w = window as unknown as { faults: string[]; watching: boolean };
    w.faults = [];
    w.watching = true;
    const gap = parseFloat(getComputedStyle(node).columnGap);
    const tick = () => {
      if (!w.watching) return;
      const box = node.getBoundingClientRect();
      let covered = box.left;
      for (const item of node.children) {
        const r = item.getBoundingClientRect();
        if (r.right + gap <= box.left || r.left >= box.right) continue;
        if (r.left > covered + 1) w.faults.push('blank');
        covered = Math.max(covered, r.right + gap);
        // The own card has no picture to wait for.
        const img = item.querySelector('img');
        if (img && r.right > box.left && !(img.complete && img.naturalWidth > 0))
          w.faults.push('picture');
      }
      if (covered < box.right - 1) w.faults.push('blank');
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
const faults = (page: Page) =>
  page.evaluate(() => {
    const w = window as unknown as { faults: string[]; watching: boolean };
    w.watching = false;
    return [...new Set(w.faults)];
  });

test('the invitation slider is endless with its buttons and keys', async ({ newDesktop }) => {
  const { page } = await newDesktop();
  await page.goto('/uk');
  await hydrated(page);
  const list = slider(page);
  const next = page.getByRole('button', { name: uk.templates.next });
  const prev = page.getByRole('button', { name: uk.templates.prev });
  await list.scrollIntoViewIfNeeded();
  const all = await designs(page);
  // Eight designs and the own card at index 1.
  expect(all).toHaveLength(9);
  expect(all[1]).toBe(uk.templates.own.title);
  // Copies are neither list items, nor read out, nor reached with Tab.
  expect(await list.locator('li[data-copy]').count()).toBeGreaterThan(0);
  expect(
    await list
      .locator('li[data-copy]')
      .evaluateAll((items) =>
        items.every((li) => li.getAttribute('aria-hidden') === 'true' && li.hasAttribute('inert')),
      ),
  ).toBe(true);
  await expect(page.locator('[aria-disabled]')).toHaveCount(0);
  // From the row Tab goes through the own card, never into a copy, then to the buttons.
  await list.focus();
  const form = page.getByRole('form', { name: uk.templates.own.form });
  const date = form.getByLabel(uk.templates.own.date);
  const action = form.getByRole('button', { name: uk.templates.own.action });
  for (const stop of [
    form.getByLabel(uk.templates.own.first),
    form.getByLabel(uk.templates.own.second),
    date,
  ]) {
    await page.keyboard.press('Tab');
    await expect(stop).toBeFocused();
  }
  for (let i = 0; i < 5; i += 1) {
    if (await action.evaluate((el) => el === document.activeElement)) break;
    await page.keyboard.press('Tab');
  }
  await expect(action).toBeFocused();
  for (const stop of [prev, next]) {
    await page.keyboard.press('Tab');
    await expect(stop).toBeFocused();
  }
  await list.focus();
  await page.keyboard.press('Home');

  expect(await resting(page)).toBe(all[0]);
  await prev.click();
  expect(await resting(page)).toBe(all[8]);
  await watch(page);
  await next.click();
  expect(await resting(page)).toBe(all[0]);
  expect(await faults(page)).toEqual([]);

  await list.focus();
  await page.keyboard.press('End');
  expect(await resting(page)).toBe(all[8]);
  await page.keyboard.press('Home');
  expect(await resting(page)).toBe(all[0]);
  // A held key: forty steps, each from the card aimed at, never out of copies.
  await watch(page);
  for (let i = 0; i < 40; i += 1) await page.keyboard.press('ArrowRight');
  expect(await resting(page)).toBe(all[40 % all.length]);
  expect(await faults(page)).toEqual([]);
});

test('a mouse drag from a copy across the seam ends on a card, and the wheel scrolls the page', async ({
  newDesktop,
}) => {
  const { page } = await newDesktop();
  await page.goto('/uk');
  await hydrated(page);
  const list = slider(page);
  await list.scrollIntoViewIfNeeded();
  const all = await designs(page);
  await page.getByRole('button', { name: uk.templates.prev }).click();
  await resting(page);
  // The card after the last design is a copy of the first one.
  const copy = list.locator('li[data-copy]').filter({ has: page.locator(`img[src="${all[0]}"]`) });
  const box = (await copy.evaluateAll((items, width) => {
    const r = items
      .map((li) => li.getBoundingClientRect())
      .find((b) => b.left > 0 && b.left < width - 60)!;
    return { x: r.left + 40, y: r.top + r.height / 2 };
  }, 1440))!;
  await watch(page);
  await page.mouse.move(box.x, box.y);
  await page.mouse.down();
  await page.mouse.move(box.x - 300, box.y, { steps: 15 });
  await expect(list).toHaveAttribute('data-dragging', '');
  await page.mouse.up();
  await resting(page);
  expect(await faults(page)).toEqual([]);

  const top = await page.evaluate(() => window.scrollY);
  const left = await list.evaluate((node) => node.scrollLeft);
  await page.mouse.wheel(0, 300);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(top + 100);
  expect(await list.evaluate((node) => node.scrollLeft)).toBe(left);
});

test('the slider keeps its card through a width change in the middle of a glide', async ({
  newDesktop,
}) => {
  const { page } = await newDesktop();
  await page.goto('/uk');
  await hydrated(page);
  await slider(page).scrollIntoViewIfNeeded();
  const all = await designs(page);
  await slider(page).focus();
  await page.keyboard.press('End');
  await resting(page);
  await watch(page);
  await page.keyboard.press('ArrowRight');
  await page.waitForTimeout(90);
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await resting(page)).toBe(all[0]);
  expect(await faults(page)).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
});

test('the script adds copies without moving the first card or shifting the page', async ({
  newDesktop,
}) => {
  type SliderShift = { value: number; sources: string[] };
  const first = async (javaScriptEnabled: boolean) => {
    const { page } = await newDesktop({ javaScriptEnabled });
    await page.goto('/uk');
    if (javaScriptEnabled) await hydrated(page);
    const x = await slider(page)
      .locator('li:not([data-copy])')
      .first()
      .evaluate((li) => li.getBoundingClientRect().left);
    const sectionHeight = await page
      .locator('#invitations')
      .evaluate((el) => el.getBoundingClientRect().height);
    let shift = 0;
    let sliderShifts: SliderShift[] = [];
    if (javaScriptEnabled) {
      const measured = await page.evaluate(
        () =>
          new Promise<{ sum: number; sliderShifts: SliderShift[] }>((done) => {
            type ShiftSource = { node?: Node };
            type ShiftEntry = PerformanceEntry & { value: number; sources?: ShiftSource[] };
            const section = document.getElementById('invitations');
            const row = document.getElementById('invitation-cards');
            const describe = (node: Node | undefined) => {
              if (!node || node.nodeType !== Node.ELEMENT_NODE) return 'unknown';
              const el = node as HTMLElement;
              const parts = [el.tagName.toLowerCase()];
              if (el.id) parts.push(`id=${el.id}`);
              if (el.className && typeof el.className === 'string') {
                const classes = el.className.trim().split(/\s+/).filter(Boolean);
                if (classes.length) parts.push(`class=${classes.join(' ')}`);
              }
              return parts.join(' ');
            };
            const inSlider = (node: Node | undefined) => {
              if (!node || node.nodeType !== Node.ELEMENT_NODE) return false;
              const el = node as Element;
              if (section?.contains(el)) return true;
              if (row && el.contains(row)) return true;
              return false;
            };
            let sum = 0;
            const sliderShifts: SliderShift[] = [];
            const obs = new PerformanceObserver((list) => {
              for (const entry of list.getEntries()) {
                const shiftEntry = entry as ShiftEntry;
                sum += shiftEntry.value;
                const related = (shiftEntry.sources ?? []).filter((s) => inSlider(s.node));
                if (related.length > 0) {
                  sliderShifts.push({
                    value: shiftEntry.value,
                    sources: related.map((s) => describe(s.node)),
                  });
                }
              }
            });
            obs.observe({ type: 'layout-shift', buffered: true });
            setTimeout(() => {
              obs.disconnect();
              done({ sum, sliderShifts });
            }, 200);
          }),
      );
      shift = measured.sum;
      sliderShifts = measured.sliderShifts;
    }
    return { x, shift, sectionHeight, sliderShifts };
  };
  const without = await first(false);
  const withScript = await first(true);
  expect(Math.abs(withScript.x - without.x)).toBeLessThanOrEqual(0.5);
  expect(Math.abs(withScript.sectionHeight - without.sectionHeight)).toBeLessThanOrEqual(0.5);
  // The first screen may shift by a trace of its own (0.00009 seen on Linux): not the slider.
  expect(withScript.shift).toBeLessThan(0.001);
  expect(
    withScript.sliderShifts,
    withScript.sliderShifts.map((item) => `${item.sources.join(', ')}: ${item.value}`).join('; '),
  ).toEqual([]);
});

test('with reduced motion a step across the seam is immediate', async ({ newDesktop }) => {
  const { page } = await newDesktop({ reducedMotion: 'reduce' });
  await page.goto('/uk');
  await hydrated(page);
  await slider(page).scrollIntoViewIfNeeded();
  const all = await designs(page);
  await page.getByRole('button', { name: uk.templates.prev }).click();
  await page.evaluate(() => new Promise(requestAnimationFrame));
  const edge = await atEdge(page);
  expect(edge.off).toBeLessThanOrEqual(1);
  expect(edge.design).toBe(all[8]);
  expect(await resting(page)).toBe(all[8]);
});

test('fast key bursts and a narrow during a glide keep the aimed card', async ({ newDesktop }) => {
  const { page } = await newDesktop();
  await page.goto('/uk');
  await hydrated(page);
  const list = slider(page);
  await list.scrollIntoViewIfNeeded();
  const all = await designs(page);
  await list.focus();
  await page.keyboard.press('Home');
  await resting(page);
  await watch(page);
  await list.evaluate((node) => {
    for (let i = 0; i < 60; i += 1) {
      node.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    }
  });
  expect(await resting(page)).toBe(all[60 % all.length]);
  expect(await faults(page)).toEqual([]);
  await watch(page);
  await list.evaluate((node) => {
    for (let i = 0; i < 60; i += 1) {
      node.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    }
  });
  expect(await resting(page)).toBe(all[0]);
  expect(await faults(page)).toEqual([]);

  await page.setViewportSize({ width: 768, height: 900 });
  await list.focus();
  await page.keyboard.press('Home');
  await resting(page);
  for (const delay of [40, 80]) {
    await page.keyboard.press('Home');
    await resting(page);
    await watch(page);
    await page.keyboard.press('ArrowRight');
    await page.waitForTimeout(delay);
    await page.setViewportSize({ width: 618, height: 900 });
    expect(await resting(page)).toBe(all[1]);
    expect(await faults(page)).toEqual([]);
    await page.setViewportSize({ width: 768, height: 900 });
    await resting(page);
  }
});

test('on a phone the slider goes past the last design to the first', async ({ newPhone }) => {
  const { page } = await newPhone();
  await page.goto('/uk');
  await hydrated(page);
  await slider(page).scrollIntoViewIfNeeded();
  const all = await designs(page);
  expect(all).toHaveLength(9);
  await page.getByRole('button', { name: uk.templates.prev }).click();
  expect(await resting(page)).toBe(all[8]);
  await watch(page);
  await page.getByRole('button', { name: uk.templates.next }).click();
  expect(await resting(page)).toBe(all[0]);
  expect(await faults(page)).toEqual([]);
});
