import type { Locator } from '@playwright/test';
import guests from '../messages/uk/guests.json' with { type: 'json' };
import { wedding } from './support/day-plan.js';
import { expect, test } from './support/test.js';

const { form } = guests;

async function centre(target: Locator) {
  await target.scrollIntoViewIfNeeded();
  const box = (await target.boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

test('typing right after adding a person stays where it was typed', async ({ newDesktop }) => {
  const owner = await newDesktop();
  const { page, context } = owner;
  const { app } = await wedding(owner);
  await page.goto(`${app}/guests`);
  await page.getByRole('button', { name: guests.add }).first().click();
  const panel = page.getByRole('dialog');
  const firstNames = panel.getByRole('textbox', { name: form.firstName, exact: true });
  const lastName = panel.getByRole('textbox', { name: form.lastName, exact: true }).first();
  const add = panel.getByRole('button', { name: form.addPerson });
  await expect(firstNames.first()).toBeFocused();

  await test.step('a person who moved on to another field is left there', async () => {
    // The click, the tap on another field and the first keys reach the page back to back, as
    // from a quick hand on a slow phone; nothing waits for the form to move focus first.
    const cdp = await context.newCDPSession(page);
    const button = await centre(add);
    const field = await centre(lastName);
    const sent = [];
    for (const { x, y } of [button, field]) {
      for (const type of ['mousePressed', 'mouseReleased'] as const) {
        sent.push(
          cdp.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 }),
        );
      }
    }
    for (const key of 'Коваль') {
      sent.push(cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key, text: key }));
      sent.push(cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key }));
    }
    await Promise.all(sent);
    await page.keyboard.type('чук', { delay: 30 });
    await expect(firstNames).toHaveCount(2);
    await expect(lastName).toHaveValue('Ковальчук');
    await expect(lastName).toBeFocused();
    await expect(firstNames.last()).toHaveValue('');
  });

  await test.step('the keyboard still lands in the new person', async () => {
    await add.focus();
    await page.keyboard.press('Enter');
    await page.keyboard.type('Марко');
    await expect(firstNames).toHaveCount(3);
    await expect(firstNames.last()).toBeFocused();
    await expect(firstNames.last()).toHaveValue('Марко');
  });
});
