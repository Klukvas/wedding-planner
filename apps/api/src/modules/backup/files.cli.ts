/** One-shot worker command. stdout is a binary pipe and no provider error is safe to log. */
import { buffer } from 'node:stream/consumers';
import { createDb, type Db } from '@wp/db';
import { loadConfig } from '../../config/env.js';
import { unlessAborted } from '../../providers/storage/storage.js';
import { backupBucket, S3ReadError } from './bucket.js';
import { copyLabel, Local, LocalCopyError } from './copies.js';
import { copyPass } from './copy.js';
import { dumpRows } from './dump.js';
import {
  DumpMismatch,
  FORMAT,
  MAX_JOURNAL_BYTES,
  InvalidList,
  JournalMismatch,
  NoRoom,
  OutOfTime,
  facts,
  stamp,
  unfinished,
  verify,
  type Codec,
  type Manifest,
  type Entry,
  type List,
} from './format.js';
import { input, number, OversizedJournal } from './input.js';
import {
  absentFiles,
  expireExports,
  missingCopies,
  recover,
  restore,
  syncStorage,
} from './restore.js';
import { retention } from './retention.js';
import { coverage, live } from './selection.js';
import { sourceSizes, storage } from './source.js';

const [command, ...args] = process.argv.slice(2);
const env = process.env;
const root = env.BACKUP_FILES_DIR || '/backup/files';
const local = new Local(root);
let db: Db | undefined;

// A reader that closed the pipe must not turn an EPIPE into a stack trace in a release log.
process.stdout.on('error', () => {
  process.exitCode = 20;
});

function database() {
  if (!env.DATABASE_URL) throw new Error();
  return (db ??= createDb({ url: env.DATABASE_URL }));
}

function flag(name: string) {
  const index = args.indexOf(name);
  if (index < 0) return false;
  args.splice(index, 1);
  return true;
}

function exact(length: number) {
  if (args.length !== length) throw new InvalidList();
}

function location(target: List['location']) {
  return target === 'local' ? local : backupBucket(env);
}

function report(counts: Record<string, number>) {
  console.error(JSON.stringify(counts));
}

// Storage keys hold only ids. Name a few of them; the count covers the rest.
function nameKeys(reason: string, keys: string[]) {
  for (const key of keys.slice(0, 20)) console.error(reason + ': ' + key);
  if (keys.length > 20) console.error('And ' + (keys.length - 20) + ' more');
}

function output(data: Buffer | string) {
  return new Promise<void>((resolve, reject) =>
    process.stdout.write(data, (error) => (error ? reject(error) : resolve())),
  );
}

async function before<T>(seconds: string, work: (signal: AbortSignal) => Promise<T>) {
  const deadline = number(seconds) * 1000;
  const remaining = deadline - Date.now();
  if (remaining <= 0 || remaining > 2 ** 31 - 1) throw new OutOfTime();
  const signal = AbortSignal.timeout(remaining);
  const result = await unlessAborted(work(signal), signal).catch((error) => {
    if (signal.aborted) throw new OutOfTime();
    throw error;
  });
  if (Date.now() >= deadline) throw new OutOfTime();
  return result;
}

async function checkCopies(list: Manifest, codec: Codec) {
  const missing = await missingCopies(location(list.location), list.entries, codec);
  report({ count: list.count, bytes: list.bytes, missing: missing.size });
  if (args[0] === '--journals' && list.location === 'local') {
    for (const copy of missing) console.error('Missing ' + copyLabel(copy));
  }
  if (missing.size && list.location === 'bucket' && args[0] === '--journals')
    console.error('Missing S3 backup copy version');
  // Name absent files before failing on missing copies, so one log shows all the set lacks.
  if (list.absent && !allowMissing) nameKeys('Absent from live storage', list.absent);
  if (missing.size && !allowMissing) throw new Error();
  absentFiles(list, allowMissing);
}

const allowMissing = flag('--allow-missing-files');

async function main() {
  if (command === 'capabilities') {
    if (flag('--restore')) {
      const probe = flag('--probe');
      const replay = flag('--replay');
      const snapshot = flag('--snapshot');
      exact(0);
      console.log(
        FORMAT,
        MAX_JOURNAL_BYTES,
        ...(probe ? ['probe'] : []),
        ...(replay ? ['replay'] : []),
        ...(snapshot ? ['snapshot'] : []),
      );
      return;
    }
    const limit = flag('--journal-limit');
    exact(0);
    console.log(limit ? MAX_JOURNAL_BYTES : FORMAT);
    return;
  }
  if (command === 'verify-replay') {
    exact(0);
    const { verifyReplay } = await import('./journal.js');
    const reader = await input(process.stdin);
    const data = await reader.journal('verified deletion journal');
    await reader.end();
    report({ verified: await verifyReplay(database(), data) });
    return;
  }
  if (command === 'probe') {
    const checkExport = flag('--export');
    const backup = flag('--backup');
    const snapshot = !checkExport && !backup && flag('--snapshot');
    exact(0);
    const { checkLiveJournal, liveSnapshot } = await import('./journal.js');
    const config = loadConfig().storage;
    const source = storage(config);
    if (checkExport) {
      const reader = await input(process.stdin);
      // A backup keeps an oversized pair. The restore limit is enforced at finish and preflight.
      // The reader reuses its frame buffer.
      const before = backup ? Buffer.from(await reader.frame()) : undefined;
      const exported = await reader.frame();
      await reader.end();
      const union = await checkLiveJournal(config, source, exported, before);
      if (union) {
        for (const line of union.values()) await output(line + '\n');
        process.exitCode = 26;
      }
    } else {
      const stored = await liveSnapshot(config, source, backup);
      if (!backup) {
        await source.list().catch((error: unknown) => {
          console.error('Cannot list live storage. Check listing permissions');
          throw error;
        });
      }
      if (snapshot || backup) await output(stored);
    }
    return;
  }
  if (command === 'expire') {
    exact(0);
    const source = storage(loadConfig().storage);
    report({ expired: await expireExports(database(), new Set(await source.list())) });
    syncStorage(source);
    return;
  }
  if (command === 'recover') {
    exact(0);
    report({ removed: await recover(root, database(), storage(loadConfig().storage)) });
    return;
  }

  if (command === 'prune') {
    if (args[0] === '--plan') {
      exact(2);
      console.log(
        retention((await buffer(process.stdin)).toString('utf8'), new Date(number(args[1]) * 1000)),
      );
      return;
    }
    exact(1 + number(args[0]));
    const { survivors } = await input(process.stdin);
    const kept = survivors(args.slice(1), (index) => report({ invalid: index }));
    report({ removed: await local.prune(kept) });
    return;
  }
  const file = (i: number) => facts.parse({ bytes: number(args[i]), sha256: args[i + 1] });
  if (command === 'check' && args[0] === '--covered') {
    exact(2);
    const { uncovered } = await import('./journal.js');
    // One line per older journal, in input order: the host removes only those marked covered.
    const missing = await uncovered(await input(process.stdin), number(args[1]));
    for (const kept of missing) await output(kept ? 'uncovered\n' : 'covered\n');
    return;
  }
  if (command === 'check' && (args[0] === '--journals' || args[0] === '--live')) {
    const live = args[0] === '--live';
    const snapshot = live && flag('--snapshot');
    if (live) exact(1);
    const { joinJournals, DamagedJournal, DamagedList, NewerJournal } =
      await import('./journal.js');
    const dump = args[1] === '--dump' ? file(2) : undefined;
    const ids = live ? Array<string>(snapshot ? 3 : 2).fill('+') : args.slice(dump ? 4 : 1);
    const skipped: string[] = [];
    const rows = await joinJournals(
      await input(process.stdin),
      ids,
      dump,
      checkCopies,
      (source) => {
        skipped.push(source);
      },
    ).catch((error: unknown) => {
      if (error instanceof DumpMismatch) console.error('Dump does not match its file list');
      if (
        error instanceof DamagedList ||
        error instanceof DamagedJournal ||
        error instanceof JournalMismatch ||
        error instanceof NewerJournal ||
        error instanceof OversizedJournal
      )
        console.error(error.message);
      throw error;
    });
    for (const source of skipped) {
      if (source) console.error('Skipped journal-' + source + '.jsonl');
      else report({ skipped: 1 });
    }
    for (const line of rows.values()) await output(line + '\n');
    if (!live) report({ joined: ids.length - skipped.length });
    return;
  }
  const id = stamp.parse(args[0]);
  if (command === 'copy') {
    const second = flag('--second');
    exact(3);
    const { codec, list, lists } = await input(process.stdin);
    const count = number(args[2]);
    if (second && !count) throw new InvalidList();
    const target = env.BACKUP_S3_BUCKET ? 'bucket' : 'local';
    if ((target === 'bucket' || env.DEPLOY_TARGET === 'production') && !codec.overhead)
      throw new InvalidList();
    let entries: Entry[] = [];
    let carried: string[] = [];
    if (second) {
      const first = await list();
      if (first.kind !== 'unfinished' || first.stamp !== id || first.location !== target)
        throw new InvalidList();
      entries = first.entries;
    }
    try {
      await before(args[1]!, async (signal) => {
        const config = loadConfig().storage;
        const source = storage(config);
        const { keys } = await live(database());
        const { sizes, unknown } = await sourceSizes(config, source, keys, signal);
        report({ unknown });
        carried = await copyPass({
          source,
          sizes,
          copies: location(target),
          codec,
          previous: lists(count - Number(second), () => {
            process.exitCode = 24;
          }),
          entries,
          wanted: keys,
          signal,
        });
      });
    } finally {
      const list = unfinished(id, target, entries);
      await output(codec.encode(list));
      report({ count: list.count, bytes: list.bytes });
    }
    if (carried.length) {
      nameKeys('Missing live file, kept its earlier copy', carried);
      // The list is written; the host still warns. An unreadable earlier list keeps its own code.
      process.exitCode ||= 28;
    }
    return;
  }

  const reader = await input(process.stdin);
  const { codec } = reader;
  const list = await reader.list();
  if (command !== 'finish') await reader.end();
  if (list.stamp !== id) throw new InvalidList();
  if (command === 'finish') {
    if (args.length !== 5) exact(6);
    if (list.kind !== 'unfinished') throw new InvalidList();
    const sql = await reader.sql();
    const journal = file(3);
    if (journal.bytes > MAX_JOURNAL_BYTES) {
      process.exitCode = 25;
      return;
    }
    const checkCoverage = async () => coverage(dumpRows(sql), list.entries, await live(database()));
    const { gone, absent } =
      args[5] === undefined ? await checkCoverage() : await before(args[5], checkCoverage);
    const manifest = {
      ...list,
      kind: 'manifest' as const,
      dump: file(1),
      journal,
      gone,
      ...(absent.length ? { absent } : {}),
    };
    await output(codec.encode(manifest));
    report({ count: list.count, bytes: list.bytes, gone });
    if (absent.length) {
      nameKeys('Absent from live storage', absent);
      // The set is written and says what it lacks. The host publishes it and warns.
      process.exitCode = 28;
    }
    return;
  }
  if (list.kind !== 'manifest') throw new InvalidList();
  if (command === 'check') {
    exact(6);
    await checkCopies(verify(list, id, file(1), stamp.parse(args[3]), file(4)), codec);
    return;
  }
  if (command === 'restore') {
    const rehearsal = flag('--rehearsal');
    exact(1);
    const config = rehearsal ? undefined : loadConfig().storage;
    report(
      await restore({
        db: database(),
        root,
        codec,
        copies: location(list.location),
        manifest: list,
        storage: config && storage(config),
        destination: config?.driver === 'fs' ? new Local(config.dir) : undefined,
        allowMissing,
      }),
    );
    return;
  }
  throw new Error();
}

try {
  await main();
} catch (error) {
  if (error instanceof S3ReadError) console.error(error.message);
  if (error instanceof LocalCopyError && (args[0] === '--journals' || command === 'restore'))
    console.error(error.message);
  const code =
    error instanceof NoRoom || (error as NodeJS.ErrnoException)?.code === 'ENOSPC'
      ? 21
      : error instanceof OutOfTime
        ? 22
        : error instanceof InvalidList || (error as Error)?.name === 'ZodError'
          ? 23
          : 20;
  report({ failed: 1 });
  process.exitCode = code;
  // A blocked database call can outlive cancellation. The unfinished list has already drained.
  if (code === 22) setTimeout(() => process.exit(22), 1000).unref();
} finally {
  await db?.$disconnect().catch(() => {
    process.exitCode ||= 20;
  });
}
