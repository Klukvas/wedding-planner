import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LIMITS } from '@wp/config/limits';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createReportGate, type ReportBudget } from '../src/report-store.js';

const limits = LIMITS.serverReports;
const HOUR = 3_600_000;
const T0 = Date.UTC(2026, 11, 1);
// Root ignores file modes, so the unwritable cases cannot be shown there.
const asRoot = process.getuid?.() === 0;

let dir: string;
let clock: number;
let lines: string[];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'report-gate-'));
  clock = T0;
  lines = [];
});
afterEach(() => {
  chmodSync(dir, 0o700);
  rmSync(dir, { recursive: true, force: true });
});

const gate = (budget: ReportBudget = 'api', directory = dir) =>
  createReportGate({ directory, budget, limits, log: (l) => lines.push(l), now: () => clock });
const sendKinds = (g: ReturnType<typeof gate>, count: number, prefix = 'K') =>
  Array.from({ length: count }, (_, i) => g.shouldSend({ kind: `${prefix}${i}` }));
const withFallback = (directory: string, fallbackDirectory: string, errors: string[] = []) =>
  createReportGate({
    directory,
    fallbackDirectory,
    budget: 'api',
    limits,
    log: (l) => lines.push(l),
    logError: (l) => errors.push(l),
    now: () => clock,
  });
const stored = (budget = 'api') => JSON.parse(readFileSync(join(dir, `${budget}.json`), 'utf8'));

describe('createReportGate', () => {
  it('writes the state to a private file before the report goes out', () => {
    expect(gate().shouldSend({ kind: 'Error:x' })).toBe(true);
    expect(statSync(join(dir, 'api.json')).mode & 0o777).toBe(0o600);
    expect(stored().ordinary).toEqual({ sent: 1, repeats: 0 });
    expect(readdirSync(dir)).toEqual(['api.json']);
  });

  it('carries the counts over a restart, including kinds it only dropped', () => {
    const first = gate();
    sendKinds(first, 2, 'Z');
    first.shouldSend({ kind: 'Z0' });
    first.shouldSend({ kind: 'Z0' });
    clock += 1;
    first.shouldSend({ kind: 'Z0' }); // dropped: known kind past its first two
    clock += 1;
    first.shouldSend({ kind: 'Y' });
    expect(stored().kinds.find((k: { kind: string }) => k.kind === 'Z0').seenAt).toBe(T0 + 1);
    sendKinds(first, 18);
    expect(sendKinds(gate(), 1, 'NEW')).toEqual([false]);
  });

  it('shares one file between two gates of the same budget', () => {
    const a = gate('cli');
    const b = gate('cli');
    expect(sendKinds(a, 18).every(Boolean)).toBe(true);
    expect(b.shouldSend({ kind: 'OTHER' })).toBe(false);
    expect(gate('worker').shouldSend({ kind: 'OTHER' })).toBe(true);
  });

  it('starts fresh from a broken or foreign file', () => {
    writeFileSync(join(dir, 'api.json'), '{"v":1,"windowS');
    writeFileSync(join(dir, 'worker.json'), JSON.stringify({ hello: 'world' }));
    expect(gate('api').shouldSend({ kind: 'A' })).toBe(true);
    expect(gate('worker').shouldSend({ kind: 'A' })).toBe(true);
    expect(stored('worker').ordinary).toEqual({ sent: 1, repeats: 0 });
  });

  it.skipIf(asRoot)('keeps the bound in memory when the directory is not writable', () => {
    chmodSync(dir, 0o500);
    const g = gate();
    expect(sendKinds(g, 20).filter(Boolean)).toHaveLength(18);
    expect(lines.filter((l) => l.includes('not writable'))).toHaveLength(1);
    const missing = gate('web', join(dir, 'no', 'such'));
    expect(missing.shouldSend({ kind: 'A' })).toBe(true);
  });

  it.skipIf(asRoot)('continues the count from the fallback after a restart', () => {
    const main = join(dir, 'main');
    const fallback = join(dir, 'fallback');
    mkdirSync(main, { mode: 0o500 });
    const errors: string[] = [];
    expect(sendKinds(withFallback(main, fallback, errors), 10).every(Boolean)).toBe(true);
    expect(errors).toEqual([
      '[api] Error report cap: state directory not usable (not writable, EACCES), using the fallback',
    ]);
    // A crash loop: each new process sees what the last ones sent.
    expect(sendKinds(withFallback(main, fallback), 10, 'B').filter(Boolean)).toHaveLength(8);
    expect(sendKinds(withFallback(main, fallback), 5, 'C').filter(Boolean)).toHaveLength(0);
    expect(readdirSync(fallback)).toEqual(['api.json']);
    expect(statSync(fallback).mode & 0o777).toBe(0o700);
    chmodSync(main, 0o700);
  });

  it.skipIf(asRoot)('stays bounded in memory when neither directory is writable', () => {
    const main = join(dir, 'main');
    const fallback = join(dir, 'fallback');
    mkdirSync(main, { mode: 0o500 });
    mkdirSync(fallback, { mode: 0o500 });
    const errors: string[] = [];
    const g = withFallback(main, fallback, errors);
    expect(sendKinds(g, 30).filter(Boolean)).toHaveLength(18);
    expect(errors).toEqual([
      '[api] Error report cap: state directory not usable (not writable, EACCES), using the fallback',
      '[api] Error report cap: fallback state directory not usable (not writable, EACCES), keeping the cap in memory only',
    ]);
    expect(g.shouldSend({ kind: 'more' })).toBe(false);
    expect(errors).toHaveLength(2);
    for (const l of [...errors, ...lines]) expect(l).not.toContain(dir);
    chmodSync(main, 0o700);
    chmodSync(fallback, 0o700);
  });

  it.skipIf(asRoot)('tries the same directory only once', () => {
    chmodSync(dir, 0o500);
    const errors: string[] = [];
    expect(sendKinds(withFallback(dir, `${dir}/`, errors), 20).filter(Boolean)).toHaveLength(18);
    expect(errors).toEqual([
      '[api] Error report cap: state directory not usable (not writable, EACCES), keeping the cap in memory only',
    ]);
  });

  it.skipIf(asRoot)('never follows a link in the fallback place', () => {
    const main = join(dir, 'main');
    const elsewhere = join(dir, 'elsewhere');
    mkdirSync(main, { mode: 0o500 });
    mkdirSync(elsewhere);
    // A directory link: the fallback is refused and the cap stays in memory.
    const linked = join(dir, 'linked');
    symlinkSync(elsewhere, linked);
    const errors: string[] = [];
    expect(sendKinds(withFallback(main, linked, errors), 20).filter(Boolean)).toHaveLength(18);
    expect(errors).toEqual([
      '[api] Error report cap: state directory not usable (not writable, EACCES; fallback a link), keeping the cap in memory only',
    ]);
    expect(readdirSync(elsewhere)).toEqual([]);

    // A file link: never read through, and the write replaces the link, not its target.
    const fallback = join(dir, 'fallback');
    mkdirSync(fallback, { mode: 0o700 });
    const target = join(elsewhere, 'full.json');
    const full = withFallback(elsewhere, elsewhere);
    sendKinds(full, 18);
    writeFileSync(target, readFileSync(join(elsewhere, 'api.json')));
    symlinkSync(target, join(fallback, 'api.json'));
    const before = readFileSync(target, 'utf8');
    expect(withFallback(main, fallback).shouldSend({ kind: 'A' })).toBe(true);
    expect(readFileSync(target, 'utf8')).toBe(before);
    expect(statSync(join(fallback, 'api.json')).isFile()).toBe(true);
    chmodSync(main, 0o700);
  });

  it.skipIf(asRoot)('does not touch the disk for a dropped report', () => {
    const g = gate();
    sendKinds(g, 18);
    const before = readFileSync(join(dir, 'api.json'), 'utf8');
    chmodSync(dir, 0o500);
    for (let i = 0; i < 1_000; i += 1) g.shouldSend({ kind: `F${i % 5}` });
    expect(readFileSync(join(dir, 'api.json'), 'utf8')).toBe(before);
    expect(lines.some((l) => l.includes('not writable'))).toBe(false);
  });

  it('logs a drop with the kind only, once an hour with the number dropped since', () => {
    const g = gate('worker');
    g.shouldSend({ kind: 'TypeError:none:jobs.ts:run' });
    g.shouldSend({ kind: 'TypeError:none:jobs.ts:run' });
    for (let i = 0; i < 50; i += 1) g.shouldSend({ kind: 'TypeError:none:jobs.ts:run' });
    expect(lines).toEqual(['[worker] Error report not sent (cap): TypeError:none:jobs.ts:run']);
    clock += HOUR + 1;
    g.shouldSend({ kind: 'TypeError:none:jobs.ts:run' }); // the hourly one goes out
    g.shouldSend({ kind: 'TypeError:none:jobs.ts:run' });
    expect(lines[1]).toBe(
      '[worker] Error report not sent (cap): TypeError:none:jobs.ts:run, 49 more dropped since the last line',
    );
    g.shouldSend({ kind: 'P', alert: true, alertText: 'payment 42' });
    g.shouldSend({ kind: 'P', alert: true, alertText: 'payment 42' });
    expect(lines[2]).toBe('[worker] Operator alert not sent (cap): P: payment 42');
  });

  it('keeps 10,000 reports in a day within the budget', () => {
    const g = gate();
    let sent = 0;
    for (let i = 0; i < 10_000; i += 1) {
      clock = T0 + Math.floor((i * 24 * HOUR) / 10_000);
      if (g.shouldSend({ kind: `K${(i * 7919) % 300}`, alert: i % 50 === 0 })) sent += 1;
    }
    expect(sent).toBeLessThanOrEqual(limits.ordinary.total + limits.alerts.total);
    // 300 kinds, each logged at most once an hour.
    expect(lines.length).toBeLessThanOrEqual(300 * 24);
  });

  it('never throws', () => {
    const broken = createReportGate({
      directory: dir,
      budget: '../etc' as ReportBudget,
      limits,
      log: () => {
        throw new Error('log down');
      },
      now: () => {
        throw new Error('clock down');
      },
    });
    expect(broken.shouldSend({ kind: 'A' })).toBe(false);
    expect(readdirSync(dir)).toEqual([]);
  });
});
