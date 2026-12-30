import type { Page } from '@playwright/test';
import common from '../messages/uk/common.json' with { type: 'json' };
import uk from '../messages/uk/landing.json' with { type: 'json' };
import { expect, test } from './support/test.js';

/**
 * The moving parts of the home page: the letter, hall drawing, reply row and invitation slider.
 * The page is rendered finished; these check that motion only ever adds to it.
 */
const words = uk.hall.drawing;

const hall = (page: Page) => page.locator('section[aria-labelledby="hall-title"]');
/** The element whose attributes say whether the drawing runs. */
const stage = (page: Page) => hall(page).locator('svg').first().locator('xpath=..');
const button = (page: Page, name: string) => hall(page).getByRole('button', { name, exact: true });

/** The slider shows its buttons once the page script has run: the sign that it is hydrated. */
const hydrated = (page: Page) =>
  expect(page.getByRole('button', { name: uk.templates.next })).toBeVisible();

/** Check the first frame directly, before a wrongly enabled slide could settle. */
async function expectRaisedLetter(page: Page) {
  const image = page.getByRole('img', { name: uk.hero.letterAlt });
  const position = await image.evaluate((img) => {
    const paper = img.closest('picture')!.parentElement!;
    const style = getComputedStyle(paper);
    return {
      animation: style.animationName,
      transform: style.transform,
      top: img.getBoundingClientRect().top - paper.parentElement!.getBoundingClientRect().top,
    };
  });
  expect(position).toEqual({ animation: 'none', transform: 'none', top: 0 });
}

const scrollTo = (page: Page, where: 'top' | 'hall') =>
  page.evaluate((target) => {
    const node = document.querySelector('section[aria-labelledby="hall-title"]');
    if (target === 'top' || !node) window.scrollTo(0, 0);
    else node.scrollIntoView({ block: 'center' });
  }, where);

test('the hall drawing waits below the screen, plays in view and pauses off it', async ({
  newDesktop,
}) => {
  const { page } = await newDesktop();
  await page.goto('/uk');
  // Armed at its first frame while still below the screen.
  await expect(stage(page)).toHaveAttribute('data-paused', '');
  await scrollTo(page, 'hall');
  await expect(stage(page)).not.toHaveAttribute('data-paused');
  await expect(stage(page)).toHaveAttribute('data-state', 'run');

  const controlBox = (name: string) =>
    button(page, name).evaluate((el) => {
      const element = el as HTMLElement;
      return [element.offsetLeft, element.offsetWidth];
    });
  const initialBox = await controlBox(words.pause);
  await button(page, words.pause).click();
  await expect(stage(page)).toHaveAttribute('data-paused', '');
  expect(await controlBox(words.resume)).toEqual(initialBox);
  await button(page, words.resume).click();
  await expect(stage(page)).not.toHaveAttribute('data-paused');

  await scrollTo(page, 'top');
  await expect(stage(page)).toHaveAttribute('data-paused', '');
  await scrollTo(page, 'hall');
  await expect(button(page, words.replay)).toBeVisible();
  await expect(stage(page)).not.toHaveAttribute('data-state');

  expect(await controlBox(words.replay)).toEqual(initialBox);
  await button(page, words.replay).click();
  await expect(stage(page)).toHaveAttribute('data-state', 'run');
});

test('with reduced motion nothing moves and the plan is finished', async ({ newDesktop }) => {
  const { page } = await newDesktop({ reducedMotion: 'reduce' });
  await page.goto('/uk');
  await expectRaisedLetter(page);
  await hydrated(page);
  await scrollTo(page, 'hall');
  await expect(hall(page).locator('svg').first()).toBeVisible();
  await expect(stage(page)).not.toHaveAttribute('data-state');
  await expect(button(page, words.pause)).toBeHidden();
  const keyframes = () =>
    page.evaluate(() => document.getAnimations().filter((a) => a instanceof CSSAnimation).length);
  expect(await keyframes()).toBe(0);
  // Short colour and opacity transitions stay under reduced motion; they end on their own.
  await expect.poll(() => page.evaluate(() => document.getAnimations().length)).toBe(0);
});

test('printed before any scrolling, the hall is finished and the reply shows its answer', async ({
  newDesktop,
}) => {
  const { page } = await newDesktop();
  await page.emulateMedia({ media: 'print' });
  await page.goto('/uk');
  await expectRaisedLetter(page);
  await hydrated(page);
  // Armed below the screen at its first frame: the state in which paper must still be finished.
  await expect(stage(page)).toHaveAttribute('data-state', 'run');
  await expect(stage(page)).toHaveAttribute('data-paused', '');
  const keyframes = () =>
    page.evaluate(() => document.getAnimations().filter((a) => a instanceof CSSAnimation).length);
  expect(await keyframes()).toBe(0);
  const shown = (label: string) =>
    page
      .locator('#guests-title')
      .locator('xpath=..')
      .getByText(label, { exact: true })
      .evaluate((node) => {
        for (let el: Element | null = node; el; el = el.parentElement) {
          const style = getComputedStyle(el);
          if (style.visibility === 'hidden' || style.opacity === '0') return false;
        }
        return true;
      });
  expect(await shown(common.response.yes)).toBe(true);
  expect(await shown(common.response.waiting)).toBe(false);
});

test('without JavaScript everything is there and no button is dead', async ({ newDesktop }) => {
  const { page } = await newDesktop({ javaScriptEnabled: false });
  await page.goto('/uk');
  await expectRaisedLetter(page);
  await expect(hall(page).locator('svg').first()).toBeVisible();
  await expect(page.getByRole('list', { name: uk.templates.list }).locator('li')).toHaveCount(8);
  await expect(page.getByRole('button', { name: uk.templates.next })).toBeHidden();
  await expect(hall(page).getByRole('button')).toBeHidden();
  await expect(page.locator('#couples')).toContainText(uk.can.items.invitations.term);
});

test('the invitation slider steps with its buttons and keys', async ({ newDesktop }) => {
  const { page } = await newDesktop();
  await page.goto('/uk');
  const list = page.getByRole('list', { name: uk.templates.list });
  const prev = page.getByRole('button', { name: uk.templates.prev });
  const next = page.getByRole('button', { name: uk.templates.next });
  const left = () => list.evaluate((node) => node.scrollLeft);
  const max = () => list.evaluate((node) => node.scrollWidth - node.clientWidth);

  await expect(prev).toHaveAttribute('aria-disabled', 'true');
  await next.click();
  await expect(prev).toHaveAttribute('aria-disabled', 'false');
  await expect.poll(left).toBeGreaterThan(100);

  await list.focus();
  await page.keyboard.press('End');
  await expect(next).toHaveAttribute('aria-disabled', 'true');
  const end = await max();
  await expect.poll(left).toBeGreaterThanOrEqual(end - 1);
  // At the end the button keeps the focus instead of losing it to a disabled state.
  await next.focus();
  await page.keyboard.press('Enter');
  await expect(next).toBeFocused();
  await expect(next).toHaveAttribute('aria-disabled', 'true');

  await list.focus();
  await page.keyboard.press('Home');
  await expect.poll(left).toBe(0);
  await expect(prev).toHaveAttribute('aria-disabled', 'true');
});

test('the last invitation stays fully visible after a slow drag to the end', async ({
  newDesktop,
}) => {
  const { page } = await newDesktop({ viewport: { width: 390, height: 844 } });
  await page.goto('/uk');
  await hydrated(page);
  const list = page.getByRole('list', { name: uk.templates.list });
  await list.scrollIntoViewIfNeeded();
  await list.evaluate((node) => {
    const cards = [...node.children] as HTMLElement[];
    node.scrollLeft = cards.at(-2)!.offsetLeft - cards[0]!.offsetLeft;
  });
  const box = (await list.boundingBox())!;
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + 300, y);
  await page.mouse.down();
  await page.mouse.move(box.x + 80, y, { steps: 12 });
  await expect(list).toHaveAttribute('data-dragging', '');
  // Hold past the flick threshold before releasing the mouse.
  await page.waitForTimeout(120);
  await page.mouse.up();
  await expect(list).not.toHaveAttribute('data-dragging');
  await expect(list.getByRole('listitem').last()).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole('button', { name: uk.templates.next })).toBeDisabled();
});

test('a mouse drag over the slider ends on a card, and the wheel still scrolls the page', async ({
  newDesktop,
}) => {
  const { page } = await newDesktop();
  await page.goto('/uk');
  await hydrated(page);
  const list = page.getByRole('list', { name: uk.templates.list });
  await list.scrollIntoViewIfNeeded();
  const box = (await list.boundingBox())!;
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + box.width / 2, y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 - 170, y, { steps: 12 });
  await page.mouse.up();
  // Where the row comes to rest, a card's left edge sits at the start, or the row is at its end.
  const resting = () =>
    list.evaluate((node) => {
      const items = [...node.children] as HTMLElement[];
      const first = items[0]!.offsetLeft;
      const max = node.scrollWidth - node.clientWidth;
      const left = node.scrollLeft;
      const onCard = items.some((item) => Math.abs(item.offsetLeft - first - left) <= 1);
      return left > 0 && !node.hasAttribute('data-dragging') && (onCard || left >= max - 1);
    });
  await expect.poll(resting).toBe(true);

  const top = await page.evaluate(() => window.scrollY);
  const left = await list.evaluate((node) => node.scrollLeft);
  await page.mouse.move(box.x + box.width / 2, y);
  await page.mouse.wheel(0, 300);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(top + 100);
  expect(await list.evaluate((node) => node.scrollLeft)).toBe(left);
});

test('on a phone the hall plays in view and offers a replay when it has finished', async ({
  newPhone,
}) => {
  const { page } = await newPhone();
  await page.goto('/uk');
  await hydrated(page);
  await scrollTo(page, 'hall');
  await expect(stage(page)).toHaveAttribute('data-state', 'run');
  await expect(stage(page)).not.toHaveAttribute('data-paused');
  // About ten seconds of drawing, then the end of its clock turns the button into Replay.
  await expect(button(page, words.replay)).toBeVisible();
  await expect(stage(page)).not.toHaveAttribute('data-state');
});

/** The rendered size of every element that holds text itself, in CSS px. */
const textSizes = (page: Page) =>
  hall(page)
    .locator('svg')
    .first()
    .evaluate((svg) =>
      // A table number and its count are tspans of one text.
      [...svg.querySelectorAll('text, tspan')]
        .filter(
          (node) =>
            node.getClientRects().length > 0 &&
            [...node.childNodes].some((child) => child.nodeType === 3 && child.textContent?.trim()),
        )
        .map((node) => {
          const matrix = node.closest('text')?.getScreenCTM();
          const size = parseFloat(getComputedStyle(node).fontSize);
          const px = matrix ? size * Math.hypot(matrix.a, matrix.b) : 0;
          return { text: node.textContent?.trim(), px };
        }),
    );

for (const [width, locale] of [
  [360, 'uk'],
  [320, 'uk'],
  [320, 'pl'],
  [320, 'en'],
] as const) {
  test(`on a ${width} px phone in ${locale} the hall text stays readable and nothing scrolls sideways`, async ({
    newPhone,
  }) => {
    const { page } = await newPhone({ viewport: { width, height: 780 }, reducedMotion: 'reduce' });
    await page.goto(`/${locale}`);
    await scrollTo(page, 'hall');
    const sizes = await textSizes(page);
    expect(sizes.length).toBeGreaterThan(5);
    for (const size of sizes) expect(size.px, size.text ?? '').toBeGreaterThanOrEqual(10.5);
    const sideways = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(sideways).toBe(0);
  });
}
