import { expect } from '@playwright/test';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { STATE_DIR } from './env.js';

/** The path and query of the newest matching link mailed to `to`; the worker sends it. */
export async function mailedLink(to: string, path: RegExp): Promise<string> {
  const dir = join(STATE_DIR, 'mail');
  let found = '';
  await expect
    .poll(
      async () => {
        const files = (await readdir(dir).catch(() => [])).filter((f) => f.endsWith('.json'));
        for (const file of files.sort().reverse()) {
          // The worker may still be writing the newest one.
          const mail = await readFile(join(dir, file), 'utf8')
            .then((text) => JSON.parse(text) as { to: string; text: string })
            .catch(() => null);
          if (mail?.to !== to) continue;
          const link = mail.text.match(/https?:\/\/\S+/g)?.find((url) => path.test(url));
          if (!link) continue;
          const url = new URL(link);
          found = url.pathname + url.search;
          return true;
        }
        return false;
      },
      { message: `a mail to ${to} with a link matching ${path}`, timeout: 30_000 },
    )
    .toBe(true);
  return found;
}
