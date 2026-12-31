import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Readable } from 'node:stream';
import { repoRoot } from '@wp/config/paths';
import type { Db } from '@wp/db';
import { randomBytes } from 'node:crypto';
import { expect, it } from 'vitest';
import { dumpRows } from '../../src/modules/backup/dump.js';
import {
  Codec,
  digest,
  InvalidList,
  MAX_JOURNAL_BYTES,
  unfinished,
  verify,
} from '../../src/modules/backup/format.js';
import { input } from '../../src/modules/backup/input.js';
import { joinJournals, verifyReplay } from '../../src/modules/backup/journal.js';
import { parseJournal } from '../../src/modules/privacy/journal.js';
import { active, coverage } from '../../src/modules/backup/selection.js';

const stamp = '20300101T000000Z.123456789';
const secret = Buffer.concat([randomBytes(32), Buffer.from([0, 10, 255])]);
const encrypted = new Codec(secret);
const plain = new Codec(Buffer.alloc(0));
const key = 'weddings/w/site/p/600.webp';
const data = randomBytes(100);
const { entry, body } = encrypted.pack(key, data, new Date());
const list = unfinished(stamp, 'local', [entry]);
const dump = digest(data);
const journal = digest(Buffer.alloc(0));
const manifest = { ...list, kind: 'manifest' as const, dump, journal, gone: 0 };
const frame = (b: Buffer) => Buffer.concat([Buffer.from(String(b.length) + '\n'), b]);

it('round trips binary frames, rejects truncation and trailing bytes before a sweep', async () => {
  const encoded = encrypted.encode(manifest);
  const wire = Buffer.concat([frame(secret), frame(encoded)]);
  const decode = async (data: Buffer, count: number) => {
    const reader = await input(Readable.from([data.subarray(0, 1), data.subarray(1)]));
    const lists = [];
    for await (const item of reader.lists(count)) lists.push(item);
    return lists;
  };
  expect(await decode(wire, 1)).toEqual([manifest]);
  await expect(decode(wire, 2)).rejects.toThrow(InvalidList);
  await expect(decode(wire.subarray(0, -1), 1)).rejects.toThrow(InvalidList);
  await expect(decode(wire, 0)).rejects.toThrow(InvalidList);
  async function* oversized() {
    yield Buffer.from('0\n67108865\n');
    throw new Error('read past the oversized header');
  }
  await expect((await input(oversized())).list()).rejects.toThrow(InvalidList);
  expect(encoded.includes(key)).toBe(false);
  expect(encrypted.encode(manifest)).not.toEqual(encoded);
  expect(() => new Codec(randomBytes(32)).decode(encoded)).toThrow(InvalidList);
  expect(() => plain.decode(encoded)).toThrow(InvalidList);
  encoded[14] = encoded[14]! ^ 1;
  expect(() => encrypted.decode(encoded)).toThrow(InvalidList);
});

it('names absent files inside the manifest and leaves the field out of a whole set', () => {
  const other = 'weddings/w/site/p/600.avif';
  const incomplete = { ...manifest, absent: [other] };
  for (const codec of [plain, encrypted]) {
    expect(codec.decode(codec.encode(incomplete))).toEqual(incomplete);
  }
  expect(plain.encode(manifest).toString()).not.toContain('absent');
  expect(plain.decode(plain.encode(manifest))).not.toHaveProperty('absent');
  for (const absent of [[], [other, other], [key], ['weddings/w/../x.png'], [42]]) {
    expect(() => plain.encode({ ...manifest, absent } as never)).toThrow();
  }
  expect(() => plain.encode({ ...list, absent: [other] } as never)).toThrow();
  // A release that predates the field refuses such a list rather than taking it as whole.
  const json = JSON.stringify(incomplete);
  const sealed = Buffer.from(
    json.slice(0, -1) + ',"checksum":"' + digest(Buffer.from(json)).sha256 + '"}',
  );
  expect(plain.decode(sealed)).toEqual(incomplete);
  const unknown = JSON.stringify({ ...manifest, lacking: [other] });
  const foreign = Buffer.from(
    unknown.slice(0, -1) + ',"checksum":"' + digest(Buffer.from(unknown)).sha256 + '"}',
  );
  expect(() => plain.decode(foreign)).toThrow(InvalidList);
});

it('binds copies to random names even when the plaintext is identical', () => {
  expect(encrypted.unpack(entry, body)).toEqual(data);
  const other = encrypted.pack(key, data, new Date());
  expect(other.entry.copy).not.toBe(entry.copy);
  expect(() => encrypted.unpack(entry, other.body)).toThrow();
  expect(() => encrypted.unpack({ ...entry, sha256: journal.sha256 }, body)).toThrow();
  const damaged = Buffer.from(body);
  damaged[20] = damaged[20]! ^ 1;
  expect(() => encrypted.unpack(entry, damaged)).toThrow();
  expect(() => new Codec(randomBytes(32)).unpack(entry, body)).toThrow();
  expect(() => plain.unpack(entry, body)).toThrow();
});

it('checks plain lists, counts, paths, versions and destination', () => {
  expect(plain.decode(plain.encode(list))).toEqual(list);
  const changed = plain.encode(list).toString().replace('600.webp', '601.webp');
  expect(() => plain.decode(Buffer.from(changed))).toThrow();
  expect(() => encrypted.encode({ ...list, count: 0 })).toThrow();
  expect(() => encrypted.encode({ ...list, entries: [{ ...entry, copy: '../bad' }] })).toThrow();
  expect(() => encrypted.encode({ ...list, location: 'bucket' })).toThrow();
  expect(() => plain.encode(unfinished(stamp, 'bucket', []))).toThrow();
  expect(() => encrypted.decode(plain.encode(list))).toThrow();
});

it('binds the dump to the original journal even if a newer journal is available', () => {
  expect(verify(manifest, stamp, dump, stamp, journal)).toEqual(manifest);
  expect(() => verify(manifest, stamp, dump, '20300102T000000Z', dump)).toThrow();
  expect(() => verify(manifest, stamp, journal, stamp, journal)).toThrow();
  expect(() => verify(manifest, stamp, dump, stamp, dump)).toThrow();
  expect(() => verify(manifest, stamp, dump, '20291231T235959Z', journal)).toThrow();
  expect(() => verify(list, stamp, dump, stamp, journal)).toThrow();
});

const newer = '20300103T000000Z';
const at = '2030-01-01T00:00:00Z';
const line = (id: string, executedAt: string | null = at, cancelledAt: string | null = null) =>
  JSON.stringify({
    id,
    kind: 'wedding',
    weddingId: id,
    requestedAt: at,
    executeAt: at,
    executedAt,
    cancelledAt,
  }) + '\n';

const empty = Buffer.alloc(0);

function replayDb(rows: object[], subjects = 0) {
  const table = { count: async () => subjects };
  return {
    deletionRequest: { findMany: async () => rows },
    wedding: table,
    studio: table,
    user: table,
    guest: table,
    dayContact: table,
    dietaryNote: table,
  } as unknown as Db;
}

it('compares replay by subject and instant, allowing older lines and settled waiting requests', async () => {
  const time = '2030-01-01T02:00:00+02:00';
  const verified =
    line('a', time) + line('b', null) + line('c', null) + line('d', null) + line('e', null, at);
  const rows = parseJournal(
    line('a') + line('b') + line('c', null, at) + line('d', null) + line('e', null, time),
  );
  const db = replayDb(
    rows
      .reverse()
      .map((row) => ({ ...row, requestedByUserId: null, guestId: null, dayContactId: null })),
  );
  await expect(verifyReplay(db, Buffer.from(verified))).resolves.toBe(5);
  await expect(verifyReplay(db, empty)).resolves.toBe(0);
});

it('requires every request, the execution time and one consistent outcome after replay', async () => {
  const done = line('a');
  const waiting = line('a', null);
  const stopped = line('a', null, at);
  const both = line('a', at, at);
  for (const [input, actual] of [
    [done, ''],
    [done, line('b')],
    [done, waiting],
    [done, stopped],
    [done, line('a', '2030-01-01T00:00:00.001Z')],
    [stopped, done],
    [stopped, waiting],
    [waiting, ''],
    [done, both],
    [waiting, both],
    [stopped, both],
  ] as const) {
    await expect(verifyReplay(replayDb(parseJournal(actual)), Buffer.from(input))).rejects.toThrow(
      InvalidList,
    );
  }
});

it.each([
  ['wedding', ['weddingId']],
  ['account', ['userId']],
  ['studio', ['studioId']],
  ['guest', ['guestId', 'weddingId']],
  ['retention', ['weddingId']],
  ['day_contact', ['dayContactId', 'weddingId']],
  ['dietary_withdrawal', ['guestId', 'weddingId']],
] as const)('checks the replayed %s target and the resulting subject', async (kind, fields) => {
  const input = Buffer.from(
    JSON.stringify({
      ...parseJournal(line('a'))[0],
      kind,
      userId: 'u',
      studioId: 's',
      guestId: 'g',
      dayContactId: '01900123-4567-789a-8bcd-0123456789ab',
    }),
  );
  const row = parseJournal(input.toString())[0]!;
  await expect(verifyReplay(replayDb([row]), input)).resolves.toBe(1);
  await expect(verifyReplay(replayDb([row], 1), input)).rejects.toThrow(InvalidList);
  for (const field of ['kind', ...fields]) {
    await expect(verifyReplay(replayDb([{ ...row, [field]: 'other' }]), input)).rejects.toThrow(
      InvalidList,
    );
  }
});

it('checks the last request across database batches', async () => {
  const text = Array.from({ length: 501 }, (_, i) => line(String(i))).join('');
  const rows = parseJournal(text);
  const db = replayDb(rows);
  await expect(verifyReplay(db, Buffer.from(text))).resolves.toBe(501);
  rows.pop();
  await expect(verifyReplay(db, Buffer.from(text))).rejects.toThrow(InvalidList);
});

function confirmed(data: string, id = stamp, codec = encrypted) {
  const bytes = Buffer.from(data);
  const list = codec.encode({ ...manifest, stamp: id, journal: digest(bytes) });
  return [codec === encrypted ? secret : empty, list, bytes];
}

function checkJournal(ids: string[], frames: Buffer[], code: number) {
  const result = spawnSync(
    process.execPath,
    ['--import', 'tsx', 'apps/api/src/modules/backup/files.cli.ts', 'check', '--journals', ...ids],
    {
      cwd: repoRoot(),
      env: { ...process.env, TSX_TSCONFIG_PATH: 'apps/api/tsconfig.json' },
      input: Buffer.concat([empty, ...frames].map(frame)),
    },
  );
  expect(result.status, result.stderr.toString()).toBe(code);
  if (code) expect(result.stdout.length).toBe(0);
  return result.stdout.toString();
}

it('joins authenticated journals in either clock order and emits the checked lines once', () => {
  const erased = '  ' + line('a').trimEnd();
  const previous = confirmed(erased);
  const selected = confirmed('', newer, plain);
  expect(checkJournal([stamp, newer], [...previous, ...selected], 0)).toBe(erased + '\n');
  expect(checkJournal([newer, stamp], [...selected, ...previous], 0)).toBe(erased + '\n');
  checkJournal([stamp, newer], [...previous, ...selected.slice(0, 2), Buffer.from(erased)], 23);
  checkJournal([stamp, newer], [...previous.slice(0, 2), empty, ...selected], 23);
  checkJournal([newer], previous, 23);
  checkJournal([stamp], [secret, previous[1]!.subarray(1), previous[2]!], 23);
}, 30000);

it.each(['.list', '.list.enc'])(
  'identifies the damaged neighbouring %s before replay',
  async (suffix) => {
    const key = suffix === '.list' ? empty : secret;
    const reader = await input(
      Readable.from([empty, ...confirmed(''), key, Buffer.from('broken'), empty].map(frame)),
    );
    await expect(joinJournals(reader, [stamp, newer], dump, async () => {})).rejects.toThrow(
      'Invalid files-' + newer + suffix,
    );
  },
);

it.each([plain, encrypted])(
  'names a mismatched journal without blaming it for a bad dump',
  async (codec) => {
    const frames = confirmed(line('a'), newer, codec);
    const join = async (data: Buffer, first: boolean, archive = dump) => {
      const wire = [empty, ...(first ? [] : confirmed('')), ...frames.slice(0, 2), data];
      const reader = await input(Readable.from(wire.map(frame)));
      return joinJournals(reader, first ? [newer] : [stamp, newer], archive, async () => {});
    };
    for (const first of [false, true]) {
      await expect(join(Buffer.from(line('b')), first)).rejects.toThrow(`journal-${newer}.jsonl`);
    }
    await expect(join(Buffer.from(line('a')), true, journal)).rejects.toThrow(InvalidList);
    await expect(join(Buffer.from(line('a')), true, journal)).rejects.not.toThrow(/journal-/);
  },
);

it('requires an unverified selection to include all known outcomes and targets', () => {
  const check = (selected: string, code = 23) =>
    checkJournal(
      ['-', stamp, '-'],
      [Buffer.from(line('a', null)), ...confirmed(line('b')), Buffer.from(selected)],
      code,
    );
  check('');
  check(line('a'));
  check(line('b'));
  check(line('b', null) + line('a'));
  check(line('b').replace('"weddingId":"b"', '"weddingId":"c"') + line('a'));
  expect(check(line('b') + line('a') + line('c'), 0)).toContain(line('c'));
}, 30000);

const cancelled = line('a', null, at);
it('rejects opposed outcomes within a line, within one journal and across verified or legacy journals', () => {
  const done = line('a');
  checkJournal([stamp], confirmed(line('a', at, at)), 23);
  checkJournal([stamp], confirmed(done + cancelled), 23);
  checkJournal([stamp, newer], [...confirmed(cancelled), ...confirmed(done, newer)], 23);
  checkJournal(['-', '-'], [Buffer.from(done), Buffer.from(done + cancelled)], 23);
  checkJournal(['-', '-'], [Buffer.from(done), Buffer.from(cancelled)], 23);
  checkJournal(
    [stamp, newer],
    [...confirmed(done), ...confirmed(done.replace('"weddingId":"a"', '"weddingId":"b"'), newer)],
    23,
  );
}, 30000);

it('joins readable unlisted snapshots, skipping a damaged one in full and warning once', async () => {
  const frames = [
    empty,
    Buffer.from(line('a')),
    Buffer.from(line('a', null) + '{}\n' + line('c') + '{'),
    Buffer.from(line('c')),
  ];
  const reader = await input(Readable.from(frames.map(frame)));
  let warnings = 0;
  const rows = await joinJournals(
    reader,
    ['?', '?', '?'],
    undefined,
    async () => {},
    () => {
      warnings++;
    },
  );
  expect([...rows.keys()]).toEqual(['a', 'c']);
  expect(warnings).toBe(1);
});

it.each([
  ['executed, then cancelled', line('a'), line('a', null, at)],
  ['cancelled, then executed', line('a', null, at), line('a')],
])('refuses backup journals that know one request as %s', async (_case, first, second) => {
  const reader = await input(
    Readable.from([empty, Buffer.from(first), Buffer.from(second)].map(frame)),
  );
  await expect(joinJournals(reader, ['?', '?'], undefined, async () => {})).rejects.toThrow(
    InvalidList,
  );
});

it('accepts a full 16 MiB journal frame', async () => {
  const data = Buffer.alloc(16 * 1024 ** 2, 10);
  const reader = await input(Readable.from([frame(empty), frame(data)]));
  expect((await reader.journal('journal')).length).toBe(data.length);
  await reader.end();
});

it.each(['?', '-', '+', stamp])(
  'refuses oversized journal %s at its header without skipping',
  async (id) => {
    async function* wire() {
      yield frame(empty);
      if (id === stamp) {
        yield frame(secret);
        yield frame(encrypted.encode(manifest));
      }
      yield Buffer.from(String(MAX_JOURNAL_BYTES + 1) + '\n');
      throw new Error('read past the oversized header');
    }
    const reader = await input(wire());
    await expect(joinJournals(reader, [id], undefined, async () => {})).rejects.toThrow(
      /too large for this release/,
    );
  },
);

it('requires every readable execution in a damaged snapshot, including after bad UTF-8', async () => {
  const damaged = Buffer.concat([
    Buffer.from(line('a')),
    Buffer.from([255, 10]),
    Buffer.from(line('b') + '{'),
  ]);
  const join = async (history: string) =>
    joinJournals(
      await input(Readable.from([empty, damaged, Buffer.from(history)].map(frame))),
      ['?', '+'],
      undefined,
      async () => {},
    );
  for (const history of [
    line('a'),
    line('b'),
    line('a') + line('b', null),
    line('a') + line('b').replace('"weddingId":"b"', '"weddingId":"c"'),
  ]) {
    await expect(join(history)).rejects.toThrow();
  }
  expect([...(await join(line('a') + line('b'))).keys()]).toEqual(['a', 'b']);
});

it('requires evidence for a cancellation or new pending request in a damaged journal', async () => {
  const join = async (history: string, ...damaged: string[]) =>
    joinJournals(
      await input(
        Readable.from(
          [empty, Buffer.from(history), ...damaged.map((row) => Buffer.from('{\n' + row))].map(
            frame,
          ),
        ),
      ),
      ['+', ...damaged.map(() => '?' + stamp)],
      undefined,
      async () => {},
    );
  const pending = line('a', null);
  const message = 'Download journal-' + stamp + '.jsonl again';
  await expect(join(pending, cancelled)).rejects.toThrow(message);
  await expect(join(line('a'), cancelled)).rejects.toThrow(message);
  await expect(join('', pending)).rejects.toThrow(message);
  await expect(
    join(line('a').replace('"weddingId":"a"', '"weddingId":"b"'), pending),
  ).rejects.toThrow(message);
  for (const order of [
    [pending, cancelled],
    [cancelled, pending],
  ]) {
    await expect(join(pending, ...order)).rejects.toThrow(message);
    await expect(join(cancelled, ...order)).resolves.toHaveProperty('size', 1);
  }
});

it('names the journal for semantic errors before or after a broken line', async () => {
  const bad = line('a').replace(/"executeAt":"[^"]+",/, '');
  for (const [id, frames] of [
    ['?' + stamp, [Buffer.from(bad)]],
    ['?' + stamp, [Buffer.from('{\n' + bad)]],
    ['-' + stamp, [Buffer.from(bad)]],
    [stamp, confirmed(bad)],
    ['?' + stamp, [Buffer.from(line('a') + cancelled)]],
  ] as const) {
    const reader = await input(Readable.from([empty, ...frames].map(frame)));
    await expect(joinJournals(reader, [id], undefined, async () => {})).rejects.toThrow(
      'Download journal-' + stamp + '.jsonl again',
    );
  }
});

it('reports the restore format and journal limit in one probe', () => {
  const result = spawnSync(
    process.execPath,
    ['--import', 'tsx', 'apps/api/src/modules/backup/files.cli.ts', 'capabilities', '--restore'],
    { cwd: repoRoot(), env: { ...process.env, TSX_TSCONFIG_PATH: 'apps/api/tsconfig.json' } },
  );
  expect(result.status).toBe(0);
  expect(result.stdout.toString()).toBe('1 ' + MAX_JOURNAL_BYTES + '\n');
});

async function checkEntry(fields: Record<string, unknown>, optional = false) {
  const reader = await input(
    Readable.from([empty, Buffer.from(JSON.stringify(fields))].map(frame)),
  );
  return joinJournals(reader, [optional ? '?' : '+'], undefined, async () => {});
}

it.each([
  'account',
  'wedding',
  'retention',
  'studio',
  'guest',
  'dietary_withdrawal',
  'day_contact',
])('checks targets and possible outcomes for %s, including legacy snapshots', async (kind) => {
  const entry = {
    ...JSON.parse(line('a')),
    kind,
    studioId: 's',
    userId: 'u',
    guestId: 'g',
    requestedByUserId: null,
    ...(kind === 'day_contact' ? { dayContactId: '01900123-4567-789a-8bcd-0123456789ab' } : {}),
  };
  await expect(checkEntry(entry)).resolves.toHaveProperty('size', 1);
  for (const cancelledAt of [null, at]) {
    const waiting = { ...entry, cancelledAt, executedAt: null };
    if (kind === 'wedding' || kind === 'account') {
      await expect(checkEntry(waiting)).resolves.toHaveProperty('size', 1);
      await expect(checkEntry({ ...waiting, weddingId: null, userId: null })).rejects.toThrow();
    } else await expect(checkEntry(waiting)).rejects.toThrow();
  }
});

it('checks persisted scalar types, including non-target fields, and flags future formats', async () => {
  const entry = JSON.parse(line('a'));
  for (const field of [
    'id',
    'kind',
    'studioId',
    'guestId',
    'userId',
    'requestedByUserId',
    'dayContactId',
    'requestedAt',
    'executeAt',
    'executedAt',
    'cancelledAt',
  ]) {
    await expect(checkEntry({ ...entry, [field]: 42 })).rejects.toThrow();
  }
  await expect(checkEntry({ ...entry, kind: ['wedding'] })).rejects.toThrow();
  for (const optional of [true, false]) {
    await expect(checkEntry({ ...entry, extra: null }, optional)).rejects.toThrow(/newer release/);
  }
});

it('requires coverage of earlier unlisted entries and adds later ones even with an explicit selection', () => {
  const done = Buffer.from(line('a'));
  const later = Buffer.from(line('b'));
  checkJournal(['?', '-'], [done, empty], 23);
  checkJournal(['?', '-'], [done, Buffer.from('{')], 20);
  checkJournal(['?', '?'], [done, Buffer.from(cancelled)], 23);
  expect(checkJournal(['?', '-', '?'], [done, done, later], 0)).toBe(line('a') + line('b'));
}, 30000);

function checkCovered(frames: Buffer[], code: number, count = frames.length - 1) {
  const result = spawnSync(
    process.execPath,
    [
      '--import',
      'tsx',
      'apps/api/src/modules/backup/files.cli.ts',
      'check',
      '--covered',
      `${count}`,
    ],
    {
      cwd: repoRoot(),
      env: { ...process.env, TSX_TSCONFIG_PATH: 'apps/api/tsconfig.json' },
      input: Buffer.concat([empty, ...frames].map(frame)),
    },
  );
  expect(result.status, result.stderr.toString()).toBe(code);
  if (code) expect(result.stdout.length).toBe(0);
  return result.stdout.toString().split('\n').filter(Boolean);
}

it('marks an older journal covered only when the newest holds each of its requests and outcomes', () => {
  const newest = Buffer.from(line('a') + line('b', null, at) + line('c', null));
  const older = [
    line('a', null),
    line('b', null, at),
    '',
    line('d'),
    line('c'),
    line('b'),
    line('a') + '{"id":',
  ].map((text) => Buffer.from(text));
  expect(checkCovered([newest, ...older], 0)).toEqual([
    'covered',
    'covered',
    'covered',
    'uncovered',
    'uncovered',
    'uncovered',
    'uncovered',
  ]);
  checkCovered([Buffer.from(line('a') + '{"id":'), newest], 20);
  checkCovered([newest, newest], 23, 2);
}, 30000);

it('refuses an oversized live frame without writing a partial replay', () => {
  const result = spawnSync(
    process.execPath,
    ['--import', 'tsx', 'apps/api/src/modules/backup/files.cli.ts', 'check', '--live'],
    {
      cwd: repoRoot(),
      env: { ...process.env, TSX_TSCONFIG_PATH: 'apps/api/tsconfig.json' },
      input: Buffer.concat([
        frame(empty),
        frame(Buffer.from(line('a'))),
        Buffer.from(String(MAX_JOURNAL_BYTES + 1) + '\n'),
      ]),
    },
  );
  expect(result.status).toBe(23);
  expect(result.stderr.toString()).toContain(
    'live journal/deletions.jsonl is too large for this release',
  );
  expect(result.stdout.length).toBe(0);
});

it('checks identity and terminal outcomes again when joining the live storage journal', () => {
  const live = (text: string, status: number) => {
    const result = spawnSync(
      process.execPath,
      ['--import', 'tsx', 'apps/api/src/modules/backup/files.cli.ts', 'check', '--live'],
      {
        cwd: repoRoot(),
        env: { ...process.env, TSX_TSCONFIG_PATH: 'apps/api/tsconfig.json' },
        input: Buffer.concat([empty, Buffer.from(line('a')), Buffer.from(text)].map(frame)),
      },
    );
    expect(result.status, result.stderr.toString()).toBe(status);
    return result.stdout.toString();
  };
  expect(live(cancelled, 23)).toBe('');
  expect(live(line('a').replace('"weddingId":"a"', '"weddingId":"b"'), 23)).toBe('');
  expect(live(line('a', null) + line('b'), 0)).toBe(line('a') + line('b'));
}, 30000);

it.each([
  ['wedding', 'weddingId'],
  ['retention', 'weddingId'],
  ['studio', 'studioId'],
  ['account', 'userId'],
  ['guest', 'weddingId'],
  ['guest', 'guestId'],
  ['dietary_withdrawal', 'weddingId'],
  ['dietary_withdrawal', 'guestId'],
  ['day_contact', 'weddingId'],
  ['day_contact', 'dayContactId'],
] as const)('rejects an execution of %s without %s', async (kind, field) => {
  const request = {
    ...JSON.parse(line('a')),
    kind,
    guestId: 'g',
    userId: 'u',
    studioId: 's',
    dayContactId: kind === 'day_contact' ? '01900123-4567-789a-8bcd-0123456789ab' : null,
  };
  for (const value of [null, undefined, '  ', 4]) {
    const data = JSON.stringify({ ...request, [field]: value });
    const reader = await input(Readable.from([empty, ...confirmed(data)].map(frame)));
    await expect(joinJournals(reader, [stamp], undefined, async () => {})).rejects.toThrow();
  }
});

it('fails the file step before publishing a journal over the restore frame limit', () => {
  const result = spawnSync(
    process.execPath,
    [
      '--import',
      'tsx',
      'apps/api/src/modules/backup/files.cli.ts',
      'finish',
      stamp,
      '0',
      dump.sha256,
      String(16 * 1024 ** 2 + 1),
      journal.sha256,
      '1',
    ],
    { cwd: repoRoot(), input: Buffer.concat([frame(empty), frame(plain.encode(list))]) },
  );
  expect(result.status, result.stderr.toString()).toBe(25);
  expect(result.stdout.length).toBe(0);
});

it('accepts all application request transitions, including cancellation followed by a new request', async () => {
  for (const kind of ['account', 'wedding']) {
    const target = kind === 'account' ? { userId: 'u', weddingId: null } : { weddingId: 'w' };
    const row = (id: string, outcome: string) =>
      JSON.stringify({ ...JSON.parse(outcome), id, kind, ...target }) + '\n';
    const pending = row('1', line('a', null));
    const cancel = row('1', cancelled);
    const done = row('1', line('a'));
    const again = row('2', line('a', null));
    const executed = row('2', line('a'));
    for (const order of [
      [pending],
      [pending, done],
      [pending, cancel],
      [pending, cancel, again],
      [pending, cancel, again, executed],
      [pending, cancel, again, row('2', cancelled)],
    ]) {
      for (const snapshots of [order, [...order].reverse()]) {
        const frames = snapshots.flatMap((data) => confirmed(data + data));
        const reader = await input(Readable.from([Buffer.concat([empty, ...frames].map(frame))]));
        const rows = await joinJournals(
          reader,
          snapshots.map(() => stamp),
          undefined,
          async () => {},
        );
        expect(rows.get('1')).toBe((order[1] ?? pending).trimEnd());
        expect(rows.get('2')).toBe((order[3] ?? order[2])?.trimEnd());
      }
    }
  }
});

it('keeps immediate erasures across repeated snapshots', () => {
  const entries = [
    { kind: 'guest', weddingId: 'w', guestId: 'g' },
    { kind: 'dietary_withdrawal', weddingId: 'w', guestId: 'g' },
    { kind: 'retention', weddingId: 'w' },
    { kind: 'studio', studioId: 's' },
    { kind: 'day_contact', weddingId: 'w', dayContactId: '01900123-4567-789a-8bcd-0123456789ab' },
  ];
  const data = entries
    .map(
      (entry) =>
        JSON.stringify({
          id: entry.kind,
          ...entry,
          requestedAt: at,
          executeAt: at,
          executedAt: at,
          cancelledAt: null,
        }) + '\n',
    )
    .join('');
  expect(checkJournal([stamp, newer], [...confirmed(data), ...confirmed(data, newer)], 0)).toBe(
    data,
  );
}, 15000);

const header =
  'COPY public."StoredFile" ("studioId", purpose, "deletedAt", "storageKey", "weddingId", "originalName", "expiresAt") FROM stdin;';
const row = ['\\N', 'site_photo', '\\N', key, 'w', 'a\\tb\\nc\\\\', '\\N'];
const sql = (values: string[]) =>
  ['-- preamble', header, values.join('\t'), '\\.', '-- done'].join('\n');

it('extracts COPY by name, decoding control, octal, hex, backslash and literal null escapes', () => {
  const values = [...row];
  values[4] = 'a\\t\\n\\r\\101\\x42\\\\N\\303\\251';
  expect(dumpRows(sql(values))[0]).toMatchObject({
    weddingId: 'a\t\n\rAB\\Né',
    studioId: null,
    storageKey: key,
  });
  expect(dumpRows(header + '\n\\.\n')).toEqual([]);
  for (const bad of [
    '',
    header,
    sql(row.slice(1)),
    sql(row).replace('purpose', 'name'),
    sql(row) + '\n' + sql(row),
  ]) {
    expect(() => dumpRows(bad)).toThrow();
  }
});

it('accepts only legitimate widths and formats in the exact folder, requiring both largest variants', () => {
  const rows = dumpRows(sql(row));
  const selected = active(rows);
  const folder = 'weddings/w/site/p/';
  expect([...selected.keys].sort()).toEqual(
    ['480.avif', '480.webp', '600.avif', '600.webp'].map((s) => folder + s),
  );
  expect(coverage(rows, [{ key }, { key: folder + '600.avif' }], selected)).toEqual({
    gone: 0,
    absent: [],
  });
  expect(coverage(rows, [{ key }], selected)).toEqual({ gone: 0, absent: [folder + '600.avif'] });
  expect(coverage(rows, [], selected).absent).toEqual([folder + '600.avif', key]);
  expect(coverage(rows, [{ key }], active([]))).toEqual({ gone: 1, absent: [] });
  for (const patch of [
    { weddingId: null },
    { purpose: 'export' },
    { deletedAt: 'now' },
    { expiresAt: 'later' },
  ]) {
    expect(active([{ ...rows[0]!, ...patch }]).keys.size).toBe(0);
  }
  expect(() => active([{ ...rows[0]!, weddingId: 'another' }])).toThrow();
});

// A separate process measures the worker's peak resident memory, including native buffers.
const worker = ['--max-old-space-size=224', '--max-semi-space-size=4', '--import', 'tsx'];
it('joins cumulative optional snapshots and the selection within a small heap', () => {
  const result = spawnSync(
    process.execPath,
    [
      '--max-old-space-size=80',
      ...worker.slice(1),
      '--input-type=module',
      '-e',
      String.raw`
      import { input } from './apps/api/src/modules/backup/input.ts';
      import { joinJournals } from './apps/api/src/modules/backup/journal.ts';
      const data = Buffer.alloc(12 * 1024 ** 2);
      const at = '2030-01-01T00:00:00Z';
      let length = 0;
      for (let i = 0; i < 60000; i++) {
        length += data.write(JSON.stringify({id:String(i),kind:'wedding',weddingId:'w',
          requestedAt:at,executeAt:at,executedAt:at})+'\n', length);
      }
      async function* wire() {
        yield Buffer.from('0\n');
        for (let i = 0; i < 4; i++) {
          yield Buffer.from(length+'\n');
          yield data.subarray(0,length);
        }
      }
      const rows = await joinJournals(await input(wire()), ['+', '?', '?', '-'], undefined, async () => {});
      console.log(rows.size);
    `,
    ],
    { cwd: repoRoot(), env: { ...process.env, TSX_TSCONFIG_PATH: 'apps/api/tsconfig.json' } },
  );
  expect(result.status, result.stderr.toString()).toBe(0);
  expect(result.stdout.toString().trim()).toBe('60000');
}, 30000);

const large = String.raw`
  import { Codec, unfinished } from './apps/api/src/modules/backup/format.ts';
  import { input } from './apps/api/src/modules/backup/input.ts';
  import { Local } from './apps/api/src/modules/backup/copies.ts';
  import { copyPass } from './apps/api/src/modules/backup/copy.ts';
  const codec = new Codec(Buffer.from('x'));
  const stamp = '20300101T000000Z';
  const make = n => codec.encode(unfinished(stamp, 'local', Array.from({ length: n }, (_, i) => ({
    key: 'weddings/' + 'w'.repeat(32) + '/site/' + String(i).padStart(32,'0') + '/1600.webp',
    copy: 'files/20300101/' + String(i).padStart(32,'0'), bytes: 1, sha256: '0'.repeat(64),
    storedAt: '2030-01-01T00:00:00.000Z'
  }))));
  const frame = data => Buffer.concat([Buffer.from(data.length + '\n'), data]);
`;

function largeInput(count: number) {
  const first = spawnSync(
    process.execPath,
    [
      '--import',
      'tsx',
      '--input-type=module',
      '-e',
      large +
        `process.stdout.write(Buffer.concat([frame(Buffer.from('x')), frame(make(${count}))]));`,
    ],
    { cwd: repoRoot(), maxBuffer: 64 * 1024 ** 2 },
  );
  expect(first.status, first.stderr.toString()).toBe(0);
  return first.stdout;
}

it('carries 130000 first-pass entries into the unfinished result even at the deadline', () => {
  const result = spawnSync(
    process.execPath,
    [
      ...worker,
      '--input-type=module',
      '-e',
      `await import('./apps/api/src/modules/backup/files.cli.ts');
       console.error('peak', process.resourceUsage().maxRSS / 1024);`,
      'files.cli.js',
      'copy',
      '20300101T000000Z',
      '1',
      '1',
      '--second',
    ],
    { cwd: repoRoot(), input: largeInput(130000), stdio: ['pipe', 'ignore', 'pipe'] },
  );
  expect(result.status, result.stderr.toString()).toBe(22);
  expect(result.stderr.toString()).toContain('"count":130000');
  const peak = Number(result.stderr.toString().split('peak ')[1]);
  console.info('second pass', peak, 'MiB peak RSS');
  expect(peak).toBeLessThan(512);
}, 30000);

it.each(['prune', 'copy'])(
  '%s reads 30 x 70000 entries below 512 MiB',
  (operation) => {
    const result = spawnSync(
      process.execPath,
      [
        ...worker,
        '--input-type=module',
        '-e',
        large +
          String.raw`
    import { readFileSync } from 'node:fs';
    const wire = readFileSync(0);
    async function* pipe() {
      const prune = process.argv[1] === 'prune';
      yield prune ? frame(Buffer.alloc(0)) : wire.subarray(0, 3);
      for (let i = 0; i < 30; i++) yield prune ? wire : wire.subarray(3);
    }
    const copies = new Local('.');
    const sizes = new Map();
    const inventory = new Map();
    const reader = await input(pipe());
    copies.inventory = async () => inventory;
    if (process.argv[1] === 'prune') {
      await copies.prune(reader.survivors(Array(30).fill(stamp + '.unfinished.enc')));
    } else {
      for (let i = 0; i < 70000; i++) {
        inventory.set('files/20300101/' + String(i).padStart(32,'0'), 29);
        sizes.set('weddings/' + 'w'.repeat(32) + '/site/' + String(i).padStart(32,'0') + '/1600.webp', 1);
      }
      const entries = [];
      copies.get = async () => Buffer.alloc(29);
      codec.unpack = () => Buffer.alloc(1);
      await copyPass({ sizes, copies, codec, previous: reader.lists(30), entries,
        signal: new AbortController().signal });
      if (entries.length !== 70000) throw Error();
    }
    console.log(process.resourceUsage().maxRSS / 1024);
    `,
        operation,
      ],
      { cwd: repoRoot(), input: largeInput(70000), timeout: 115000 },
    );
    expect(result.status, result.stderr.toString()).toBe(0);
    const peak = Number(result.stdout.toString());
    console.info(operation, peak, 'MiB peak RSS');
    expect(peak).toBeGreaterThan(0);
    expect(peak).toBeLessThan(512);
  },
  120000,
);

it('advertises the live probe separately from the manifest format and journal limit', () => {
  const result = spawnSync(
    process.execPath,
    [
      '--import',
      'tsx',
      'apps/api/src/modules/backup/files.cli.ts',
      'capabilities',
      '--restore',
      '--probe',
    ],
    { cwd: repoRoot(), env: { ...process.env, TSX_TSCONFIG_PATH: 'apps/api/tsconfig.json' } },
  );
  expect(result.status).toBe(0);
  expect(result.stdout.toString()).toBe('1 ' + MAX_JOURNAL_BYTES + ' probe\n');
});

it('advertises replay verification to the worker selector', () => {
  const result = spawnSync(
    process.execPath,
    [
      '--import',
      'tsx',
      'apps/api/src/modules/backup/files.cli.ts',
      'capabilities',
      '--restore',
      '--probe',
      '--replay',
    ],
    { cwd: repoRoot() },
  );
  expect(result.status).toBe(0);
  expect(result.stdout.toString()).toBe('1 ' + MAX_JOURNAL_BYTES + ' probe replay\n');
});

it('checks a pre-migration S3 export without database access and requires all stored outcomes', async () => {
  const requests: string[] = [];
  let journal = line('a') + line('b');
  let denyList = false;
  const server = createServer((req, res) => {
    const listing = req.url!.includes('list-type');
    requests.push(req.method + (listing ? ' list' : ' journal'));
    if (listing && denyList) {
      res.writeHead(403);
      res.end('<Error><Code>AccessDenied</Code></Error>');
      return;
    }
    res.writeHead(200, { 'transfer-encoding': 'chunked' });
    res.end(
      listing ? '<ListBucketResult><IsTruncated>false</IsTruncated></ListBucketResult>' : journal,
    );
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const run = async (exported?: string) => {
    const child = spawn(
      process.execPath,
      [
        '--import',
        'tsx',
        'apps/api/src/modules/backup/files.cli.ts',
        'probe',
        ...(exported === undefined ? [] : ['--export']),
      ],
      {
        cwd: repoRoot(),
        env: {
          NODE_ENV: 'test',
          WP_SKIP_DOTENV: '1',
          TSX_TSCONFIG_PATH: 'apps/api/tsconfig.json',
          STORAGE_DRIVER: 's3',
          S3_BUCKET: 'live',
          S3_ACCESS_KEY_ID: 'test',
          S3_SECRET_ACCESS_KEY: 'test',
          S3_ENDPOINT: 'http://127.0.0.1:' + (server.address() as AddressInfo).port,
          DATABASE_URL: 'postgresql://127.0.0.1:1/unavailable',
        },
      },
    );
    let output = '';
    child.stdout.on('data', (chunk) => {
      output += chunk;
    });
    child.stderr.on('data', (chunk) => {
      output += chunk;
    });
    child.stdin.end(
      exported === undefined ? empty : Buffer.concat([frame(empty), frame(Buffer.from(exported))]),
    );
    const code = await new Promise((resolve, reject) =>
      child.on('error', reject).on('close', resolve),
    );
    return { code, output };
  };
  try {
    expect(await run()).toEqual({ code: 0, output: '' });
    expect(requests.splice(0)).toEqual(['GET journal', 'GET list']);
    denyList = true;
    expect(await run()).toMatchObject({
      code: 20,
      output: expect.stringContaining('listing permissions'),
    });
    expect(requests.splice(0)).toEqual(['GET journal', 'GET list']);
    expect(await run(line('b') + line('a') + line('c'))).toEqual({ code: 0, output: '' });
    expect((await run(line('a'))).code).toBe(23);
    expect((await run(line('a') + line('b', null))).code).toBe(23);
    journal = '';
    expect(await run('')).toEqual({ code: 0, output: '' });
    journal = '{';
    expect((await run('')).code).not.toBe(0);
    expect(requests).toEqual(Array(5).fill('GET journal'));
  } finally {
    server.closeAllConnections();
    server.close();
  }
}, 30000);
