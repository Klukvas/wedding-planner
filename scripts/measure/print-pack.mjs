// Time from asking for the PDF pack (hall plan, list, cards) to holding the file, for 150 guests
// seated at 18 tables. Needs a production build with its worker running, and poppler-utils:
//   WP_SLOT=0 pnpm e2e --serve                               (in another terminal)
//   WP_SLOT=0 pnpm exec tsx scripts/measure/print-pack.mjs
// Environment: WP_SLOT (0), BASE_URL, DATABASE_URL (default: the e2e database of the slot),
// STORAGE_DIR (var/e2e/storage), OUT (var/measure/print-pack.json), RUNS (3),
// PDF_BUDGET_MS (30000).
// The request and the polling every 1.5 s are those of the print screen, with its default options.
// Exit code: 0 within budget, 1 budget missed, 2 nothing could be measured.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { buildHouseholds, inviteToAfterparty } from '../synthetic/guests.js';
import { buildHall, HALL, seatGuests } from '../synthetic/hall.js';
import { createRandom } from '../synthetic/random.js';
import { BASE, createAccount, load, median, requireStack, writeResult } from './lib.mjs';

const RUNS = Number(process.env.RUNS ?? 3);
const BUDGET_MS = Number(process.env.PDF_BUDGET_MS ?? 30_000);
const GUESTS = 150;
const TABLES = 18;
const POLL_MS = 1500;
const GIVE_UP_MS = 5 * 60_000;
const run = promisify(execFile);

export async function prepare({ api, db, userId, checkout }) {
  const wedding = await api('POST', '/weddings', {
    partner1Name: 'Олена',
    partner2Name: 'Тарас',
    date: new Date(Date.now() + 200 * 86_400_000).toISOString().slice(0, 10),
    city: 'Львів',
    locales: ['uk'],
    defaultLocale: 'uk',
    events: [
      { kind: 'ceremony', startTime: '14:00' },
      { kind: 'banquet', startTime: '16:00' },
      { kind: 'afterparty', startTime: '22:00' },
    ],
  });
  // Eighteen tables and PDF are beyond the free plan.
  if (checkout) await checkout(wedding.id);
  else
    await db.payment.create({
      data: {
        weddingId: wedding.id,
        userId,
        planKey: 'couple_full',
        interval: 'once',
        currency: 'UAH',
        amountMinor: 99900,
        status: 'paid',
        provider: 'fake',
        requestId: `measure-${wedding.id}`,
      },
    });
  const base = `/weddings/${wedding.id}`;
  const { events } = await api('GET', `${base}/events`);
  const eventId = (kind) => events.find((e) => e.kind === kind).id;

  const households = buildHouseholds(createRandom(1), 'measure', GUESTS);
  inviteToAfterparty(households, 40);
  for (const household of households) {
    await api('POST', `${base}/households`, {
      name: household.name,
      eventIds: ['ceremony', 'banquet', ...(household.afterparty ? ['afterparty'] : [])].map(
        eventId,
      ),
      guests: household.guests.map(({ firstName, lastName, ageGroup, side, groupName }) => ({
        firstName,
        lastName,
        ageGroup,
        side,
        groupName,
      })),
    });
  }

  const floor = `${base}/events/${eventId('banquet')}`;
  await api('PUT', `${floor}/floor`, HALL);
  const hall = buildHall('measure');
  const ids = new Map();
  for (const { id, tableLabel, text, seatCount, ...element } of hall) {
    const before = new Set(ids.values());
    await api('POST', `${floor}/floor/elements`, {
      ...element,
      ...(seatCount ? { seatCount, tableLabel } : {}),
      ...(text ? { text } : {}),
    });
    const { elements } = await api('GET', `${floor}/floor`);
    ids.set(id, elements.find((e) => !before.has(e.id)).id);
  }

  const { guests } = await api('GET', `${floor}/floor`);
  const key = (g) => `${g.firstName} ${g.lastName}`;
  const unused = Map.groupBy(guests, key);
  const real = new Map(
    households.flatMap((h) => h.guests.map((g) => [g.id, unused.get(key(g)).shift().id])),
  );
  // Nobody has answered yet, so everyone gets a seat.
  const waiting = households.map((h) => ({
    ...h,
    guests: h.guests.map((g) => ({ ...g, reply: 'pending' })),
  }));
  const ops = seatGuests(waiting, hall, GUESTS).map((seat) => ({
    guestId: real.get(seat.guestId),
    expect: null,
    to: { elementId: ids.get(seat.elementId), seatIndex: seat.seatIndex },
  }));
  for (let at = 0; at < ops.length; at += 100) {
    await api('POST', `${floor}/seating/batch`, { ops: ops.slice(at, at + 100) });
  }
  const plan = await api('GET', `${floor}/floor`);
  assert.equal(plan.elements.filter((e) => e.seatCount > 0).length, TABLES);
  assert.equal(plan.assignments.filter((a) => a.seat).length, GUESTS);
  return { base, eventId: eventId('banquet'), guests };
}

/** Opens the file with poppler; every guest has to be in it. */
async function inspect(file, guests) {
  const [info, text] = await Promise.all([
    run('pdfinfo', [file]),
    run('pdftotext', ['-enc', 'UTF-8', file, '-'], { maxBuffer: 1 << 26 }),
  ]);
  const pages = Number(info.stdout.match(/^Pages:\s+(\d+)/m)[1]);
  // A name may wrap anywhere, so spaces and hyphens are ignored.
  const squash = (value) => value.replace(/[\s-]+/g, '').toLocaleLowerCase('uk');
  const printed = squash(text.stdout);
  const missing = guests.filter(
    (g) => !printed.includes(squash(g.firstName)) || !printed.includes(squash(g.lastName)),
  );
  assert.equal(missing.length, 0, `${missing.length} guests are not in the PDF`);
  // At least the plan, the list, the cards of tables and places and the kitchen page.
  assert.ok(pages >= 10 && pages <= 80, `${pages} pages is not a sensible pack`);
  return pages;
}

export async function order({ api, send }, { base, eventId, guests }, file) {
  const started = performance.now();
  const { id } = await api('POST', `${base}/exports`, {
    kind: 'print_package',
    eventId,
    paper: 'a3',
    names: true,
    dietary: false,
  });
  let item;
  do {
    assert.ok(performance.now() - started < GIVE_UP_MS, 'The export did not finish');
    await delay(POLL_MS);
    item = (await api('GET', `${base}/exports`)).exports.find((e) => e.id === id);
    assert.notEqual(item.status, 'failed', `The export failed: ${item.errorCode}`);
  } while (!item.downloadUrl);
  const response = await send('GET', item.downloadUrl.replace('/api/v1', ''));
  const data = await response.body();
  const ms = Math.round(performance.now() - started);
  await writeFile(file, data);
  const pages = await inspect(file, guests);
  const workerMs = Date.parse(item.finishedAt) - Date.parse(item.createdAt);
  await api('DELETE', `${base}/exports/${id}`);
  return { ms, workerMs, pages, bytes: data.length, load: load() };
}

async function main() {
  await requireStack();
  const dir = await mkdtemp(join(tmpdir(), 'measure-pdf-'));
  let account;
  const runs = [];
  try {
    account = await createAccount('Олена');
    console.log(`preparing ${GUESTS} guests at ${TABLES} tables on ${BASE}`);
    const wedding = await prepare(account);
    for (let i = 0; i < RUNS; i += 1) {
      runs.push(await order(account, wedding, join(dir, 'pack.pdf')));
    }
  } finally {
    await account?.remove();
    await rm(dir, { recursive: true, force: true });
  }
  console.table(
    runs.map((r, i) => ({
      run: i + 1,
      'ready ms': r.ms,
      'queued and rendered ms': r.workerMs,
      pages: r.pages,
      KB: Math.round(r.bytes / 1024),
      load: r.load,
    })),
  );
  const medianMs = median(runs.map((r) => r.ms));
  // Every run has to make it: a couple waits for one file, not for a median.
  const missed = runs.some((r) => r.ms > BUDGET_MS);
  console.log(`median ${medianMs} ms`);
  console.log(missed ? 'OVER BUDGET' : 'within budget', JSON.stringify({ pdfMs: BUDGET_MS }));
  await writeResult('print-pack', {
    at: new Date().toISOString(),
    base: BASE,
    budgetMs: BUDGET_MS,
    medianMs,
    missed,
    runs,
  });
  process.exitCode = missed ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await main();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 2;
  }
}
