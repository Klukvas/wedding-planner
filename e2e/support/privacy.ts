import type { Locator, Page } from '@playwright/test';
import invitation from '../../messages/uk/invitation.json' with { type: 'json' };
import type { Api } from './api.js';
import { expect } from './test.js';

export const narrowPhone = { viewport: { width: 360, height: 800 } };

// Server props are JSON on client navigation and embedded as a JSON string in HTML.
export async function replacePageProp(
  page: Page,
  path: string,
  name: string,
  original: unknown,
  replacement: () => unknown,
) {
  await page.route(
    (url) => url.pathname === path,
    async (route) => {
      // Static prefetches can contain just the route tree, without any page props.
      if (route.request().headers()['next-router-prefetch'] === '1') return route.continue();
      const response = await route.fetch();
      const body = await response.text();
      const prop = (value: unknown) => {
        const json = `"${name}":${JSON.stringify(value)}`;
        return route.request().isNavigationRequest() ? JSON.stringify(json).slice(1, -1) : json;
      };
      const updated = body.replaceAll(prop(original), prop(replacement()));
      if (updated === body) {
        await route.abort();
        throw new Error(`Could not replace the "${name}" prop on ${path}`);
      }
      await route.fulfill({ response, body: updated });
    },
  );
}

export async function expectTouchTarget(target: Locator) {
  await expect(target).toBeVisible();
  const box = await target.boundingBox();
  expect(box?.height).toBeGreaterThanOrEqual(44);
  expect(box?.width).toBeGreaterThanOrEqual(44);
}

async function expectNoOverflow(page: Page) {
  const width = await page.locator('html').evaluate((root) => root.scrollWidth);
  expect(width).toBeLessThanOrEqual(page.viewportSize()!.width);
}

export async function expectResponsiveWidths(page: Page, check?: () => Promise<void>) {
  const original = page.viewportSize()!;
  try {
    for (const width of [320, 360, 768, 1440]) {
      await page.setViewportSize({ ...original, width });
      await expectNoOverflow(page);
      await check?.();
    }
  } finally {
    await page.setViewportSize(original);
  }
}

export async function openInvitation(page: Page, api: Api, base: string) {
  const family = await api('POST', `${base}/households`, {
    name: 'Гостинні',
    guests: [{ firstName: 'Марта' }, { firstName: 'Остап' }],
  });
  const { url } = await api('POST', `${base}/households/${family.id}/invite-link`);
  await page.goto(new URL(url).pathname);
  await page.getByRole('link', { name: invitation.envelope.open }).click();
  const reply = page.getByRole('link', { name: invitation.reply.cta });
  await expect(reply).toBeVisible();
  return { reply, guestId: family.guests[0].id as string };
}
