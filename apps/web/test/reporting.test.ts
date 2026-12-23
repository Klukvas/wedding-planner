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

  it('keeps addresses, phone numbers and quoted text out of the message', () => {
    const event = sentryEvent(
      errorReport(new Error('No "Olena Kovalenko" for olena@example.test, +380 67 123 45 67')),
      { ...meta, source: 'web-server' },
    );
    const sent = JSON.stringify(event);
    for (const secret of ['Olena', 'olena@', '123 45']) expect(sent).not.toContain(secret);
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
