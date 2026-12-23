import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { coverCrop } from '../apps/web/src/components/site/crop.js';
import { expect, test } from './support/test.js';

const css = readFileSync(join(process.cwd(), 'apps/web/src/components/site/crop.css'), 'utf8');

/** Frame, photograph, chosen point and what lies over the foot: wide, tall, clamped, covered. */
const CASES = [
  [[360, 300], [1600, 1067], [0.8, 0.38], 0],
  [[360, 300], [900, 1350], [0.5, 0.82], 56],
  [[300, 500], [1600, 1000], [0.75, 0.5], 0],
  [[500, 120], [900, 1350], [0.3, 0.24], 0],
  [[96, 96], [1600, 400], [0.02, 0.5], 0],
  [[720, 848], [1600, 1067], [0.28, 0.8], 0],
  [[180, 225], [400, 3000], [0.5, 1], 40],
] as const;

async function laidOut(page: Page) {
  await page.setContent(
    `<style>${css}</style>` +
      CASES.map(([[fw, fh], [w, h], [x, y], hidden]) => {
        const picture = `data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' width='${w}' height='${h}'/>`;
        const vars = `--fx:${x};--fy:${y};--ar:${w / h};--hidden:${hidden}px`;
        return `<picture style="width:${fw}px;height:${fh}px;${vars}"><img src="${picture}"></picture>`;
      }).join(''),
  );
  return page.locator('img').evaluateAll((images) =>
    images.map((image) => {
      const box = image.getBoundingClientRect();
      const frame = image.parentElement!.getBoundingClientRect();
      return {
        x: box.x - frame.x,
        y: box.y - frame.y,
        width: box.width,
        height: box.height,
      };
    }),
  );
}

test('the stylesheet crops a photograph as the rule says, on a phone and a computer', async ({
  newPhone,
  newDesktop,
}) => {
  for (const open of [newPhone, newDesktop]) {
    const { page } = await open();
    const boxes = await laidOut(page);
    CASES.forEach(([[fw, fh], [w, h], [x, y], hidden], i) => {
      const rule = coverCrop({ width: fw, height: fh }, { width: w, height: h }, { x, y }, hidden);
      for (const side of ['x', 'y', 'width', 'height'] as const) {
        // Browsers snap to fractions of a pixel.
        expect(Math.abs(boxes[i]![side] - rule[side]), `case ${i}, ${side}`).toBeLessThan(1);
      }
    });
  }
});
