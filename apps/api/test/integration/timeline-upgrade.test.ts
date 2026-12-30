import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { repoRoot } from '@wp/config/paths';
import { testDatabaseUrl } from '@wp/config/runtime';
import { hashPassword } from '@wp/core/password';
import { deriveLinkToken, hashToken } from '@wp/core/tokens';
import { createDb } from '@wp/db';
import { seedPlans } from '@wp/db/seed';
import { expect, it, onTestFinished } from 'vitest';
import { ok } from './fixtures.js';
import { addEvent, buyFull } from './floor-fixtures.js';
import { errorCode, startTestApp, type TestApp } from './harness.js';
import { addLegacyDay } from './legacy-day.js';

const dbDir = join(repoRoot(), 'packages/db');
const migrations = join(dbDir, 'prisma/migrations');
// CI checks out only the current revision. The migration history includes the schema of b559a4c.
const lastLegacy = '20261225120000_hall_parts';
// These change the rows below, so they run only after the rows exist.
const laterMigrations = [
  '20261228010000_day_contacts',
  '20261228020000_timeline_role_shares',
  '20261230020000_privacy_acceptance',
];

function migrate(url: string, names: string[]) {
  const input = names
    .map((name) => readFileSync(join(migrations, name, 'migration.sql'), 'utf8'))
    .join('\n');
  execFileSync(join(dbDir, 'node_modules/.bin/prisma'), ['db', 'execute', '--stdin'], {
    cwd: dbDir,
    env: { ...process.env, WP_SKIP_DOTENV: '1', DATABASE_URL: url },
    input,
    stdio: 'pipe',
  });
}

async function temporaryDatabase() {
  const url = new URL(testDatabaseUrl());
  const base = decodeURIComponent(url.pathname.slice(1));
  if (!/^[a-zA-Z0-9_]+$/.test(base)) throw new Error('Unsupported test database name');
  // PostgreSQL silently truncates identifiers past 63 bytes. Keep the whole random suffix.
  const name = base.slice(0, 38) + '_upgrade_' + randomUUID().replaceAll('-', '').slice(0, 16);
  const admin = createDb({ url: url.href });
  onTestFinished(() => admin.$disconnect());
  await admin.$executeRawUnsafe(`CREATE DATABASE "${name}"`);
  onTestFinished(async () => {
    await admin.$executeRawUnsafe(`DROP DATABASE "${name}"`);
  });
  url.pathname = '/' + name;
  return url.href;
}

async function legacyUser(t: TestApp) {
  const userId = randomUUID();
  const email = userId + '@example.test';
  const password = 'correct-horse-battery';
  const [user] = await t.db.$queryRaw<Record<string, unknown>[]>`
    INSERT INTO "User" ("id", "email", "passwordHash", "name", "termsVersion", "termsAcceptedAt", "updatedAt")
    VALUES (${userId}, ${email}, ${await hashPassword(password)}, 'Test Person', 'legacy', now(), now())
    RETURNING *`;
  return { user, userId, email, password };
}

async function legacyUserWithoutTerms(t: TestApp) {
  const userId = randomUUID();
  const [user] = await t.db.$queryRaw<Record<string, unknown>[]>`
    INSERT INTO "User" ("id", "email", "passwordHash", "name", "updatedAt")
    VALUES (${userId}, ${userId + '@example.test'}, ${await hashPassword('correct-horse-battery')}, 'Test Person', now())
    RETURNING *`;
  expect(user).toMatchObject({ termsVersion: null, termsAcceptedAt: null });
  return { user, userId };
}

async function legacyScene(t: TestApp) {
  const account = await legacyUser(t);
  const { userId } = account;
  const weddingId = randomUUID();
  await t.db.$executeRaw`
    INSERT INTO "Wedding" ("id", "publicId", "finderSlug", "partner1Name", "partner2Name", "date",
      "city", "timezone", "currency", "locales", "defaultLocale", "createdByUserId", "updatedAt")
    VALUES (${weddingId}, ${weddingId}, ${weddingId}, 'Олена', 'Тарас', '2030-06-15',
      'Львів', 'Europe/Kyiv', 'UAH', '{uk,en}', 'uk', ${userId}, now())`;
  await t.db.weddingMember.create({ data: { weddingId, userId, role: 'couple' } });
  await buyFull(t, weddingId, userId);
  const eventId = await addEvent(t, weddingId);
  return { ...account, weddingId, eventId };
}

it('deploys the migration history into an empty database', async () => {
  const url = await temporaryDatabase();
  execFileSync(join(dbDir, 'node_modules/.bin/prisma'), ['migrate', 'deploy'], {
    cwd: dbDir,
    env: { ...process.env, WP_SKIP_DOTENV: '1', DATABASE_URL: url },
    stdio: 'pipe',
  });
  const db = createDb({ url });
  onTestFinished(() => db.$disconnect());
  expect(await db.dayContact.count()).toBe(0);
  expect(await db.timelineShareContact.count()).toBe(0);
}, 60_000);

it('upgrades a populated b559a4c timeline without changing the public bytes or revocation', async () => {
  const url = await temporaryDatabase();
  const names = readdirSync(migrations)
    .filter((name) => /^\d{14}_/.test(name))
    .sort();
  expect(names).toContain(lastLegacy);
  // Today's client needs current tables such as Payment while creating the scenes.
  migrate(
    url,
    names.filter((name) => !laterMigrations.includes(name)),
  );
  // The legacy files were recorded under the old default product name.
  const t = await startTestApp({ env: { DATABASE_URL: url, BRAND_NAME: 'Wedding Planner' } });
  onTestFinished(() => t.close());
  await seedPlans(t.db, {});
  const first = await legacyScene(t);
  const { weddingId, eventId } = first;
  const id = randomUUID();
  const keyring = t.config.inviteKeyring;
  const token = deriveLinkToken(keyring, 'timeline', id, 1);
  await t.db.$executeRaw`
    INSERT INTO "TimelineItem" ("id", "weddingId", "eventId", "startTime", "title", "responsible", "updatedAt")
    VALUES (${randomUUID()}, ${weddingId}, ${eventId}, '15:00', 'Welcome', 'Host', now())`;
  await t.db.$executeRaw`
    INSERT INTO "TimelineShare" ("id", "weddingId", "eventId", "label", "tokenHash", "keyVersion")
    VALUES (${id}, ${weddingId}, ${eventId}, 'Guest', ${hashToken(token)}, ${keyring.currentVersion})`;
  // A link without an event shows every event; another wedding keeps the first link's bytes.
  const day = await legacyScene(t);
  const withoutTerms = await legacyUserWithoutTerms(t);
  await addLegacyDay(t, day.weddingId, day.eventId);
  const allId = randomUUID();
  const allToken = deriveLinkToken(keyring, 'timeline', allId, 1);
  await t.db.$executeRaw`
    INSERT INTO "TimelineShare" ("id", "weddingId", "eventId", "label", "tokenHash", "keyVersion")
    VALUES (${allId}, ${day.weddingId}, NULL, 'Everyone', ${hashToken(allToken)}, ${keyring.currentVersion})`;
  migrate(url, laterMigrations);
  const unset = { termsAcceptedLocale: null, privacyNoticeVersion: null };
  for (const { user, userId } of [first, day, withoutTerms]) {
    expect(await t.db.user.findUniqueOrThrow({ where: { id: userId } })).toEqual({
      ...user,
      ...unset,
    });
  }
  // A rolled-back writer knows only the original columns, even after the upgrade.
  expect((await legacyUserWithoutTerms(t)).user).toMatchObject(unset);
  const account = await legacyUser(t);
  expect(account.user).toMatchObject(unset);
  const returning = t.client();
  const login = await ok(
    returning.post<{ csrfToken: string }>('/auth/login', {
      email: account.email,
      password: account.password,
    }),
  );
  returning.csrf = login.csrfToken;
  const readAccount = () => t.db.user.findUniqueOrThrow({ where: { id: account.userId } });
  expect(await readAccount()).toMatchObject(unset);
  await ok(returning.patch('/auth/me', { name: 'Updated Person', locale: 'pl' }));
  expect(await readAccount()).toMatchObject({
    ...unset,
    name: 'Updated Person',
    locale: 'pl',
    termsVersion: 'legacy',
    termsAcceptedAt: account.user!.termsAcceptedAt,
  });

  const path = '/public/timeline-shares/' + token;
  const response = await fetch(t.url + '/api/v1' + path);
  expect(response.status).toBe(200);
  expect(await response.text()).toBe(
    readFileSync(new URL('./legacy-timeline.txt', import.meta.url), 'utf8'),
  );
  const all = await fetch(t.url + '/api/v1/public/timeline-shares/' + allToken);
  expect(all.status).toBe(200);
  expect(await all.text()).toBe(readFileSync(new URL('./legacy-day.txt', import.meta.url), 'utf8'));
  const client = t.client();
  const session = await ok(
    client.post<{ csrfToken: string }>('/auth/login', {
      email: first.email,
      password: first.password,
    }),
  );
  client.csrf = session.csrfToken;
  await ok(client.request('DELETE', `/weddings/${weddingId}/timeline/shares/${id}`), 204);
  expect(errorCode(await t.client().get(path))).toBe('link_revoked');
}, 60_000);
