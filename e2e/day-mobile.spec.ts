import { randomUUID } from 'node:crypto';
import { buyCoupleFull } from './support/billing.js';
import {
  checkMobilePlan,
  expectCopied,
  createShare,
  planRead,
  refocusPlan,
  wedding,
} from './support/day-plan.js';
import { expect, test } from './support/test.js';

test('cabinet and public day plan have 44px targets and localized credits at 360px', async ({
  newPhone,
}) => {
  const viewport = { width: 360, height: 740 };
  const couple = await newPhone({ viewport });
  const guest = await newPhone({ viewport });
  const { api, base, app, contacts } = await wedding(couple, true);
  await couple.page.goto(app + '/billing');
  await buyCoupleFull(couple.page);
  const {
    events: [event],
  } = await api('GET', base + '/timeline');
  await api('PATCH', base + '/events/' + event.id, { address: 'Rynek 5' });
  const contact = await api('POST', contacts, {
    requestId: randomUUID(),
    source: 'manual',
    name: 'Ola',
    role: 'host',
    phone: '+380670013945',
  });
  const { share } = await createShare(api, base, {
    label: 'Ola',
    role: 'host',
    blocks: ['timeline', 'contacts', 'addresses'],
    contactIds: [contact.id],
  });
  await checkMobilePlan(couple, guest, app, new URL(share.url).pathname);
});

test('a contacts-only page excludes the schedule and loses a deleted contact at 360px', async ({
  newPhone,
}) => {
  const viewport = { width: 360, height: 740 };
  const couple = await newPhone({ viewport });
  const { page } = couple;
  const { api, base, app, contacts } = await wedding(couple, true);
  await page.goto(app + '/billing');
  await buyCoupleFull(page);
  const {
    events: [event],
  } = await api('GET', base + '/timeline');
  const name = 'PickedHost286';
  const phone = '+380670013952';
  const { id } = await api('POST', contacts, {
    requestId: randomUUID(),
    source: 'manual',
    name,
    role: 'host',
    phone,
  });
  const item = { title: 'PrivateDance751', startTime: '21:47', location: 'PrivateHall619' };
  await api('PATCH', base + '/events/' + event.id, { address: 'PrivateStreet893' });
  await api('POST', base + '/timeline/items', {
    eventId: event.id,
    ...item,
    responsibleContactId: id,
  });
  const draft = { role: 'host', label: 'Host', contactIds: [id] };
  const only = await createShare(api, base, { ...draft, blocks: ['contacts'] });
  const mixed = await createShare(api, base, {
    ...draft,
    label: 'Team',
    blocks: ['timeline', 'contacts'],
  });
  const guest = await newPhone({ viewport });
  const visit = async (url: string) => {
    const response = await guest.page.goto(new URL(url).pathname);
    const scripts = (await guest.page.locator('script').allTextContents()).join('');
    return [await response!.text(), scripts];
  };
  for (const payload of await visit(only.share.url)) {
    expect(payload).toContain(name);
    expect(payload).toContain(phone);
    for (const hidden of [...Object.values(item), 'PrivateStreet893']) {
      expect(payload).not.toContain(hidden);
    }
  }
  await expect(guest.page.getByRole('heading', { name })).toBeVisible();
  await expect(guest.page.locator('#schedule, #addresses')).toHaveCount(0);
  await page.goto(app + '/timeline?tab=contacts');
  await page.getByRole('button', { name: /Редагувати контакт.*PickedHost286/ }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Видалити', exact: true }).click();
  const warning = page.getByRole('alertdialog');
  await expect(warning).toContainText(name);
  await expect(warning).toContainText('може знову відкритися');
  const deletion = page.waitForRequest(
    (req) => req.method() === 'DELETE' && new URL(req.url()).pathname.endsWith(contacts + '/' + id),
  );
  await warning.getByRole('button', { name: 'Видалити контакт' }).click();
  expect(new URL((await deletion).url()).searchParams.get('confirmActiveShare')).toBe('true');
  await expect(page.getByRole('dialog')).toBeHidden();
  await expect(page.getByText(name, { exact: true })).toHaveCount(0);
  for (const link of [only.share, mixed.share]) {
    for (const payload of await visit(link.url)) {
      expect(payload).not.toContain(name);
      expect(payload).not.toContain(phone);
    }
    await expect(guest.page.locator('#contacts')).toHaveCount(0);
    if (link === only.share) {
      await expect(guest.page.getByRole('heading', { name: 'Посилання закрито' })).toBeVisible();
    } else {
      await expect(guest.page.getByText(item.title)).toBeVisible();
    }
  }
});

test('refusing a vendor copy clears the selection and company even if revalidation fails', async ({
  newPhone,
}) => {
  const couple = await newPhone({ viewport: { width: 360, height: 740 } });
  const { page } = couple;
  const { api, base, app, contacts } = await wedding(couple, true);
  await page.goto(app + '/billing');
  await buyCoupleFull(page);
  await api('POST', base + '/budget/vendors', {
    name: 'Studio837',
    contactName: 'Vendor927',
    phone: '+380670013950',
  });
  await page.goto(app + '/timeline?tab=contacts');
  await page.getByRole('button', { name: 'Фотограф' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Як додати', { exact: true }).selectOption('vendor');
  await dialog.getByRole('button', { name: /Vendor927/ }).click();
  await expect(dialog.getByLabel('Компанія', { exact: true })).toHaveValue('Studio837');
  await page.route('**' + contacts, (route) =>
    route.request().method() === 'POST'
      ? route.fulfill({ status: 403, json: { error: { code: 'forbidden' } } })
      : route.fulfill({ status: 429, json: { error: { code: 'rate_limited' } } }),
  );
  const failed = planRead(page, contacts, 429);
  await dialog.getByRole('button', { name: 'Додати контакт' }).click();
  await failed;
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('button', { name: 'Фотограф' })).toHaveCount(0);
  await expect(page.locator('body')).not.toContainText(/Studio837|Vendor927|380670013950/);
});

for (const resource of ['contacts', 'timeline']) {
  test(`a ${resource} refusal on refocus clears the plan and an open preview`, async ({
    newPhone,
  }) => {
    const couple = await newPhone({ viewport: { width: 360, height: 740 } });
    const { page } = couple;
    const { api, app, base, contacts } = await wedding(couple, true);
    await page.goto(app + '/billing');
    await buyCoupleFull(page);
    const { id } = await api('POST', contacts, {
      requestId: randomUUID(),
      source: 'manual',
      name: 'Host751',
      role: 'host',
    });
    const { share } = await createShare(api, base, {
      label: 'Team',
      role: 'host',
      blocks: ['contacts'],
      contactIds: [id],
    });
    await page.clock.install();
    await page.goto(app + '/timeline');
    const address = page.getByRole('textbox', { name: 'Посилання: Team', exact: true });
    const copy = page.getByRole('button', { name: 'Копіювати посилання: Team' });
    const open = page.getByRole('link', { name: 'Відкрити: Team' });
    await expect(address).toHaveValue(share.url);
    await expect(copy).toBeEnabled();
    await expect(open).toHaveAttribute('href', share.url);
    const initial = planRead(page, contacts, 200);
    await page.getByRole('button', { name: 'Нове посилання' }).click();
    await initial;
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('checkbox', { name: /Host751/ }).check();
    await dialog.getByRole('button', { name: 'Переглянути' }).click();
    await expect(dialog.getByRole('article')).toContainText('Host751');
    const path = resource === 'contacts' ? contacts : base + '/timeline';
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let requests = 0;
    // Keep successful sibling reads from repopulating the plan during the assertion.
    const reads = [contacts, base + '/timeline', base + '/timeline/shares'];
    await page.route(
      (url) => reads.some((read) => url.pathname.endsWith(read)),
      async (route) => {
        if (!route.request().url().endsWith(path)) {
          await gate;
          return route.continue();
        }
        if (++requests > 1) await gate;
        await route.fulfill({ status: 403, json: { error: { code: 'forbidden' } } });
      },
    );
    const cleared = async () => {
      await expect(dialog).toBeHidden();
      await expect(address).toHaveCount(0);
      await expect(copy).toHaveCount(0);
      await expect(open).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Нове посилання' })).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Додати пункт' })).toHaveCount(0);
    };
    await refocusPlan(page, path, 403);
    const repeated = page.waitForResponse(
      (response) => response.url().endsWith(path) && response.status() === 403,
    );
    try {
      await expect.poll(() => requests).toBe(2);
      await cleared();
    } finally {
      release();
    }
    expect(await (await repeated).finished()).toBeNull();
    await cleared();
  });
}

test('a contacts outage leaves adding, editing and moving schedule items available', async ({
  newPhone,
}) => {
  const couple = await newPhone();
  const { page } = couple;
  const { api, app, base, contacts } = await wedding(couple, true);
  await page.goto(app + '/billing');
  await buyCoupleFull(page);
  const { share } = await createShare(api, base, {
    label: 'Team',
    role: 'other',
    blocks: ['timeline'],
    contactIds: [],
  });
  await page.route('**' + contacts, (route) =>
    route.fulfill({ status: 500, json: { error: { code: 'internal_error' } } }),
  );
  const failed = planRead(page, contacts, 500);
  await page.goto(app + '/timeline');
  await failed;
  await expect(page.getByText('Team', { exact: true })).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Посилання: Team', exact: true })).toHaveValue(
    share.url,
  );
  await expect(page.getByRole('link', { name: 'Відкрити: Team' })).toHaveAttribute(
    'href',
    share.url,
  );
  await expectCopied(
    page,
    page.getByRole('button', { name: 'Копіювати посилання: Team' }),
    share.url,
  );
  const revoke = page.getByRole('button', { name: 'Відкликати посилання: Team' });
  await revoke.click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Відкликати посилання' }).click();
  await expect(page.getByText('Відкликано', { exact: true })).toBeVisible();
  await expect(revoke).toHaveCount(0);
  expect(await api('GET', base + '/timeline/shares')).toMatchObject([{ status: 'revoked' }]);
  const dialog = page.getByRole('dialog');
  const title = dialog.getByLabel('Що відбувається', { exact: true });
  for (const [name, time] of [
    ['First', '17:00'],
    ['Second', '18:00'],
  ] as const) {
    await page.getByRole('button', { name: 'Додати пункт' }).click();
    await expect(dialog.getByLabel('Відповідальний контакт', { exact: true })).toBeDisabled();
    if (name === 'First') {
      await dialog.getByRole('button', { name: 'Додати', exact: true }).click();
      await expect(title).toBeFocused();
      await expect(title).toBeInViewport({ ratio: 1 });
    }
    await title.fill(name);
    await dialog.getByLabel('Початок', { exact: true }).fill(time);
    await dialog.getByRole('button', { name: 'Додати', exact: true }).click();
    await expect(dialog).toBeHidden();
  }
  await page.getByRole('button', { name: 'Змінити: Second' }).click();
  await title.fill('Music');
  await dialog.getByRole('button', { name: 'Зберегти' }).click();
  const moved = page.waitForResponse(
    (response) => response.url().endsWith(base + '/timeline/reorder') && response.ok(),
  );
  await page.getByRole('button', { name: 'Підняти вище: Music' }).click();
  await moved;
  await expect(page.getByRole('button', { name: 'Підняти вище: Music' })).toBeDisabled();
});

for (const failure of ['lost reply', '404']) {
  test(`deleting a contact after a ${failure} clears its assignment`, async ({ newPhone }) => {
    const couple = await newPhone();
    const { page } = couple;
    const { api, app, base, contacts } = await wedding(couple, true);
    await page.goto(app + '/billing');
    await buyCoupleFull(page);
    const { id } = await api('POST', contacts, {
      requestId: randomUUID(),
      source: 'manual',
      name: 'Host726',
      role: 'host',
    });
    const timeline = base + '/timeline';
    const { events } = await api('GET', timeline);
    await api('POST', timeline + '/items', {
      eventId: events[0].id,
      title: 'Music',
      startTime: '17:00',
      responsibleContactId: id,
    });
    await page.goto(app + '/timeline');
    const host = page.getByText('Host726', { exact: true });
    await expect(host).toBeVisible();
    await expect(page.getByRole('button', { name: 'Нове посилання' })).toBeEnabled();
    const initial = planRead(page, contacts, 200);
    await page.getByRole('tab', { name: 'Контакти', exact: true }).click();
    await initial;
    await page.getByRole('button', { name: /Редагувати контакт.*Host726/ }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Видалити', exact: true }).click();
    if (failure === '404') {
      await api('DELETE', contacts + '/' + id + '?version=0');
    } else {
      await page.route('**' + contacts + '/' + id + '?*', async (route) => {
        expect((await route.fetch()).status()).toBe(204);
        await route.abort('failed');
      });
    }
    const deletion = page.waitForRequest(
      (req) =>
        req.method() === 'DELETE' && new URL(req.url()).pathname.endsWith(contacts + '/' + id),
    );
    const refreshed = planRead(page, contacts, 200);
    await page.getByRole('alertdialog').getByRole('button', { name: 'Видалити контакт' }).click();
    const response = await (await deletion).response();
    expect(response?.status() ?? null).toBe(failure === '404' ? 404 : null);
    await refreshed;
    await expect(page.getByRole('dialog')).toBeHidden();
    await expect(host).toHaveCount(0);
    const reloaded = planRead(page, timeline, 200);
    await page.getByRole('tab', { name: 'Розклад', exact: true }).click();
    await reloaded;
    await expect(page.getByText('Music', { exact: true })).toBeVisible();
    await expect(host).toHaveCount(0);
  });
}

test('contact actions scroll above the cabinet navigation and tabs split the row', async ({
  newPhone,
}) => {
  const couple = await newPhone({ viewport: { width: 360, height: 740 } });
  const { page } = couple;
  const { api, app, contacts } = await wedding(couple);
  for (let i = 0; i < 8; i++) {
    await api('POST', contacts, {
      requestId: randomUUID(),
      source: 'manual',
      name: 'Host' + i,
      role: 'host',
      phone: '+380670013945',
    });
  }
  await page.goto(app + '/timeline?tab=contacts');
  const tabs = page.getByRole('tablist');
  const edit = page.getByRole('button', { name: /Редагувати контакт.*Host6/ });
  await expect(edit).toBeVisible();
  for (const height of [740, 560]) {
    await page.setViewportSize({ width: 360, height });
    const widths = await tabs
      .getByRole('tab')
      .evaluateAll((buttons) => buttons.map((button) => button.getBoundingClientRect().width));
    expect(widths).toHaveLength(2);
    expect(widths[0]).toBe(widths[1]);
    expect(widths[0]).toBeGreaterThan(140);
    await edit.focus();
    await edit.evaluate((button) => button.scrollIntoView({ block: 'end' }));
    await expect(edit).toBeFocused();
    const nav = await page.locator('[data-cabinet-tabbar]:visible').boundingBox();
    const box = await edit.boundingBox();
    expect(box!.y + box!.height).toBeLessThan(nav!.y);
  }
});
