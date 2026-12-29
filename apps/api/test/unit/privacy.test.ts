import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { failureForStorage } from '../../src/infra/queues.js';
import { mergeJournal, parseJournal } from '../../src/modules/privacy/journal.js';
import { checkJournal } from '../../src/modules/privacy/replay.js';
import { retentionStep } from '../../src/modules/privacy/retention.js';
import { zip } from '../../src/modules/privacy/zip.js';

const day = (date: string) => new Date(`${date}T12:00:00Z`);

describe('a journal before a restore', () => {
  const entry = {
    id: 'a',
    kind: 'wedding',
    weddingId: 'w',
    requestedAt: '2030-01-01T00:00:00.000Z',
    executeAt: '2030-02-01T00:00:00.000Z',
    cancelledAt: null,
    executedAt: null,
  };
  const line = (change: object = {}) => `${JSON.stringify({ ...entry, ...change })}\n`;

  it('is readable when empty or whole', () => {
    expect(checkJournal('')).toBe(0);
    expect(checkJournal(line() + line({ id: 'b', executedAt: entry.executeAt }))).toBe(2);
  });

  it('accepts mixed generations and refuses incomplete contact erasures on import', () => {
    const contact = {
      kind: 'day_contact',
      id: 'b',
      dayContactId: '018f13c1-6db4-7aae-8765-00b1e997a813',
      executedAt: entry.executeAt,
    };
    const mixed = line() + line(contact);
    expect(checkJournal(mixed)).toBe(2);
    expect(parseJournal(mixed).map((e) => e.dayContactId)).toEqual([null, contact.dayContactId]);
    for (const change of [
      { dayContactId: '' },
      { dayContactId: 'contact' },
      { dayContactId: contact.dayContactId.toUpperCase() },
      { dayContactId: contact.dayContactId + ' ' },
      { phoneE164: '+380670013945' },
      { executedAt: true },
      { weddingId: null },
      { executeAt: 'bad' },
      { executedAt: null },
      { executedAt: 'bad' },
      { cancelledAt: entry.executeAt },
    ]) {
      const bad = line({ ...contact, ...change });
      expect(() => parseJournal(bad)).toThrow();
      expect(() => checkJournal(bad)).toThrow();
    }
  });

  it.each([
    ['cut short', line() + line().slice(0, 30)],
    ['not a journal', 'PGDMP\n'],
    ['other JSON', '{}\n'],
    ['of an unknown kind', line({ kind: 'everything' })],
    ['with a broken time', line({ executedAt: 'soon' })],
    ['without the time it was asked', line({ requestedAt: null })],
  ])('is refused when %s', (_case, text) => {
    expect(() => checkJournal(text)).toThrow();
  });
});

describe('retention dates', () => {
  // Six months after 15 June is 15 December, the notice goes on 1 December.
  const wedding = {
    date: new Date('2030-06-15'),
    timezone: 'Europe/Kyiv',
    retentionNoticeAt: null as Date | null,
    purgedAt: null as Date | null,
  };

  it('tells two weeks ahead, then purges', () => {
    expect(retentionStep(wedding, day('2030-11-30'))).toBeNull();
    expect(retentionStep(wedding, day('2030-12-01'))).toBe('notice');
    const noticed = { ...wedding, retentionNoticeAt: day('2030-12-01') };
    expect(retentionStep(noticed, day('2030-12-14'))).toBeNull();
    expect(retentionStep(noticed, day('2030-12-15'))).toBe('purge');
    expect(
      retentionStep({ ...noticed, purgedAt: day('2030-12-15') }, day('2031-01-01')),
    ).toBeNull();
  });

  it('leaves the full two weeks after a late notice', () => {
    expect(retentionStep(wedding, day('2031-03-01'))).toBe('notice');
    const late = { ...wedding, retentionNoticeAt: day('2031-03-01') };
    expect(retentionStep(late, day('2031-03-14'))).toBeNull();
    expect(retentionStep(late, day('2031-03-15'))).toBe('purge');
  });

  it('tells again when the wedding date was moved', () => {
    const moved = {
      ...wedding,
      date: new Date('2030-09-15'),
      retentionNoticeAt: day('2030-12-01'),
    };
    expect(retentionStep(moved, day('2030-12-20'))).toBeNull();
    expect(retentionStep(moved, day('2031-03-01'))).toBe('notice');
  });
});

describe('the two weeks across a clock change', () => {
  // Kyiv leaves summer time on 27 October 2030 and enters it on 30 March 2031. The letter names
  // the day fourteen calendar days after the one it was sent on, in the wedding's time.
  const autumn = { ...wedding(), date: new Date('2030-04-15') };
  // Sent at 00:30 on 20 October (UTC+3); the letter names 3 November.
  const sentAutumn = new Date('2030-10-19T21:30:00Z');
  const lastHourAutumn = new Date('2030-11-02T21:30:00Z'); // 23:30 on 2 November (UTC+2)
  const firstMinuteAutumn = new Date('2030-11-02T22:00:00Z'); // 00:00 on 3 November
  const spring = { ...wedding(), date: new Date('2030-09-15') };
  // Sent at 23:30 on 20 March (UTC+2); the letter names 3 April.
  const sentSpring = new Date('2031-03-20T21:30:00Z');

  function wedding() {
    return {
      timezone: 'Europe/Kyiv',
      retentionNoticeAt: null as Date | null,
      retentionNoticeTriedAt: null as Date | null,
      purgedAt: null as Date | null,
    };
  }

  it('erases nothing before the day named in a letter sent just after midnight', () => {
    const noticed = {
      ...autumn,
      retentionNoticeAt: sentAutumn,
      retentionNoticeTriedAt: sentAutumn,
    };
    expect(retentionStep(noticed, lastHourAutumn)).toBeNull();
    expect(retentionStep(noticed, firstMinuteAutumn)).toBe('purge');
  });

  it('erases on the day named in the letter when the clocks went forward', () => {
    const noticed = {
      ...spring,
      retentionNoticeAt: sentSpring,
      retentionNoticeTriedAt: sentSpring,
    };
    expect(retentionStep(noticed, new Date('2031-04-02T20:59:59Z'))).toBeNull();
    expect(retentionStep(noticed, new Date('2031-04-02T21:00:00Z'))).toBe('purge'); // 00:00 (UTC+3)
  });

  it('waits the same calendar days after a first attempt that was never delivered', () => {
    const tried = { ...autumn, retentionNoticeTriedAt: sentAutumn };
    expect(retentionStep(tried, lastHourAutumn)).toBe('notice');
    expect(retentionStep(tried, firstMinuteAutumn)).toBe('purge');
    const triedSpring = { ...spring, retentionNoticeTriedAt: sentSpring };
    expect(retentionStep(triedSpring, new Date('2031-04-02T20:59:59Z'))).toBe('notice');
    expect(retentionStep(triedSpring, new Date('2031-04-02T21:00:00Z'))).toBe('purge');
  });
});

describe('the deletion journal', () => {
  const entry = {
    id: 'a',
    kind: 'wedding' as const,
    userId: null,
    weddingId: 'w',
    studioId: null,
    guestId: null,
    dayContactId: null,
    requestedByUserId: null,
    requestedAt: day('2030-01-01'),
    executeAt: day('2030-01-31'),
    cancelledAt: null,
    executedAt: null,
  };

  it('never forgets that something was executed, even after a restore', () => {
    const executed = { ...entry, executedAt: day('2030-01-31') };
    const restored = mergeJournal([executed], [entry]);
    expect(restored).toEqual([executed]);
    expect(mergeJournal(restored, [{ ...entry, id: 'b' }])).toHaveLength(2);
    expect(parseJournal(`${JSON.stringify(executed)}\n`)).toEqual([executed]);
  });
});

describe('the zip writer', () => {
  it('produces an archive the system unzip accepts', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'wp-zip-'));
    const big = Buffer.alloc(200_000, 'рядок ');
    const chunks: Buffer[] = [];
    for await (const chunk of Readable.from(
      zip([
        { name: 'data.json', data: () => Buffer.from('{}') },
        { name: 'files/гості.csv', data: () => Promise.resolve(big) },
        { name: 'empty', data: () => Buffer.alloc(0) },
      ]),
    )) {
      chunks.push(chunk as Buffer);
    }
    const path = join(dir, 'out.zip');
    await writeFile(path, Buffer.concat(chunks));
    const check = await promisify(execFile)('python3', [
      '-I',
      '-c',
      'import sys,zipfile\nz=zipfile.ZipFile(sys.argv[1])\nassert z.testzip() is None\n' +
        'print(len(z.read("files/гості.csv")), len(z.namelist()))',
      path,
    ]);
    expect(check.stdout.trim()).toBe(`${big.length} 3`);
    await rm(dir, { recursive: true, force: true });
  });
});

describe('failed jobs', () => {
  it('keep no addresses or numbers in what is stored about them', () => {
    const error = new Error('550 no mailbox <olena@example.test> for +380 67 123 45 67');
    const stored = failureForStorage(error);
    expect(stored.message).toBe('550 no mailbox <[address]> for [redacted]');
    expect(stored.stack).not.toMatch(/olena|\+380/);
    const database = Object.assign(new Error('Key (email)=(olena@example.test) exists'), {
      severity: 'ERROR',
      code: '23505',
    });
    expect(failureForStorage(database).message).toBe('Database error');
  });
});
