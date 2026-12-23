import { describe, expect, it } from 'vitest';
import { errorReport, parseDsn, scrubPath, sentryEvent } from '../src/lib/reporting/event.js';

const TOKEN = 'Ab3dEf6hIj9kLm2nOp5qRs8tUv1wXy4z';
const meta = { id: 'a'.repeat(32), time: '2027-01-01T00:00:00Z', environment: 'test' } as const;

describe('error reports', () => {
  it('keeps personal links out of the path and the stack', () => {
    for (const path of [`/i/${TOKEN}`, `/t/${TOKEN}?from=sms`]) {
      expect(scrubPath(path)).not.toContain(TOKEN);
    }
    const error = new Error(`Request to /i/${TOKEN} failed`);
    error.stack = `Error: x\n    at load (https://app.example/i/${TOKEN}?a=1:10:5)`;
    const event = sentryEvent(errorReport(error, `/i/${TOKEN}`), { ...meta, source: 'browser' });
    expect(JSON.stringify(event)).not.toContain(TOKEN);
  });

  it('sends no message at all: names need no quotes to give a person away', () => {
    const error = Object.assign(new TypeError('Olena Kovalenko: allergic to peanuts'), {
      code: 'E_SEAT',
    });
    error.stack = `TypeError: ${error.message}\n    at save (https://app.example/_next/a.js:1:2)`;
    const report = errorReport(error);
    const event = sentryEvent(report, { ...meta, source: 'browser' });
    expect(JSON.stringify([report, event])).not.toMatch(/Olena|peanut/);
    expect(event.exception.values[0]).toMatchObject({
      type: 'TypeError',
      value: 'E_SEAT',
      stacktrace: { frames: [{ function: 'save', lineno: 1, colno: 2 }] },
    });
  });

  it('keeps sentences out of the type, the code and the frames', () => {
    const event = sentryEvent(
      {
        name: 'Olena Kovalenko',
        code: 'Olena Kovalenko',
        stack: 'at Olena: peanuts (Olena Kovalenko:1:2)',
      },
      { ...meta, source: 'browser' },
    );
    expect(JSON.stringify(event)).not.toMatch(/Olena|peanut/);
  });

  it('reads where to send from the DSN and refuses a broken one', () => {
    expect(parseDsn('https://key@errors.example/42')).toEqual({
      url: 'https://errors.example/api/42/envelope/',
      key: 'key',
    });
    expect(parseDsn('https://errors.example/42')).toBeNull();
    expect(parseDsn('not a dsn')).toBeNull();
  });
});
