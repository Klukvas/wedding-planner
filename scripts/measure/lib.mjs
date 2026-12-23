// What the measuring scripts share: the running stack, a throw-away account and its removal.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { loadavg } from 'node:os';
import { dirname, resolve } from 'node:path';
import { request } from '@playwright/test';
import { fromRoot, loadRootEnv } from '@wp/config/paths';
import { createDb } from '@wp/db';

loadRootEnv();

const SLOT = Number(process.env.WP_SLOT ?? 0);
export const BASE = process.env.BASE_URL ?? `http://localhost:${3000 + 10 * SLOT}`;
const DATABASE =
  process.env.DATABASE_URL ?? `postgresql://wedding:wedding@127.0.0.1:5432/wedding_${SLOT}_e2e`;
const STORAGE = fromRoot(process.env.STORAGE_DIR ?? 'var/e2e/storage');

export async function requireStack() {
  const up = await fetch(`${BASE}/api/v1/health`).then(
    (response) => response.ok,
    () => false,
  );
  if (!up) {
    throw new Error(
      `The stack is not running at ${BASE}. Start it in another terminal:\n` +
        `  WP_SLOT=${SLOT} pnpm e2e --serve`,
    );
  }
}

/** An address of its own, as a reverse proxy would report it, so per-address limits stay apart. */
export const address = () => `10.${[...randomBytes(3)].join('.')}`;

/**
 * Registers a verified couple and returns a client of the API acting as them. `remove` deletes
 * the couple, their weddings and the files of those, and must be called in the end.
 */
export async function createAccount(name) {
  const db = createDb({ url: DATABASE });
  const context = await request.newContext({
    baseURL: BASE,
    extraHTTPHeaders: { 'x-forwarded-for': address() },
  });
  const send = async (method, path, options = {}) => {
    const { cookies } = await context.storageState();
    const csrf = cookies.find((c) => c.name.endsWith('wp_csrf'))?.value;
    const response = await context.fetch(`/api/v1${path}`, {
      method,
      ...options,
      headers: { origin: BASE, ...(csrf ? { 'x-csrf-token': csrf } : {}) },
    });
    if (!response.ok()) {
      const text = await response.text();
      assert.fail(`${method} ${path}: ${response.status()} ${text.slice(0, 300)}`);
    }
    return response;
  };
  const api = async (method, path, data) => {
    const text = await (await send(method, path, { data })).text();
    return text ? JSON.parse(text) : null;
  };

  let userId;
  let removal;
  const remove = () =>
    (removal ??= (async () => {
      try {
        if (!userId) return;
        const weddings = await db.wedding.findMany({
          where: { createdByUserId: userId },
          select: { id: true },
        });
        const ids = weddings.map((w) => w.id);
        await db.payment.deleteMany({ where: { weddingId: { in: ids } } });
        await db.wedding.deleteMany({ where: { id: { in: ids } } });
        await db.user.delete({ where: { id: userId } });
        // With the file storage of a local stack; everything of a wedding is under its own folder.
        for (const id of ids) {
          await rm(resolve(STORAGE, 'weddings', id), { recursive: true, force: true });
        }
      } finally {
        await db.$disconnect();
        await context.dispose();
      }
    })());
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.once(signal, () => remove().finally(() => process.exit(130)));
  }

  try {
    const email = `measure-${randomBytes(6).toString('hex')}@example.test`;
    const { user } = await api('POST', '/auth/register', {
      email,
      password: randomBytes(18).toString('base64url'),
      name,
      locale: 'uk',
    });
    const known = await db.user.findUnique({ where: { id: user.id } });
    assert.ok(
      known,
      `The account ${email} is not in the database: set DATABASE_URL to the one of the stack`,
    );
    userId = user.id;
    await db.user.update({ where: { id: userId }, data: { emailVerifiedAt: new Date() } });
  } catch (error) {
    await remove();
    throw error;
  }
  return { api, send, db, userId, remove };
}

export const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};

export const load = () => Math.round(loadavg()[0] * 10) / 10;

/** Writes the result to OUT, or to var/measure/<name>.json. */
export async function writeResult(name, result) {
  const file = resolve(process.env.OUT ?? fromRoot(`var/measure/${name}.json`));
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, `${JSON.stringify(result, null, 2)}\n`);
  console.log(`result: ${file}`);
}
