import { describe, expect, it, vi } from 'vitest';
import { CreemPayments } from '../../src/providers/payments/creem.js';
import { DisabledPayments } from '../../src/providers/payments/disabled.js';
import { FakePayments } from '../../src/providers/payments/fake.js';
import { modeOfBase, modeVerdict } from '../../src/providers/payments/mode.js';

const creem = (apiBase: string) =>
  new CreemPayments(
    { apiKey: 'creem_test_example', webhookSecret: 'whsec', apiBase },
    vi.fn<typeof fetch>(),
  );

describe('payment modes', () => {
  it('takes the live mode only from the live Creem host', () => {
    expect(modeOfBase('https://api.creem.io/v1')).toBe('live');
    expect(modeOfBase('https://api.creem.io/v1/')).toBe('live');
    expect(modeOfBase('https://test-api.creem.io/v1')).toBe('test');
    expect(modeOfBase('http://127.0.0.1:9/v1')).toBe('test');
    expect(modeOfBase('https://api.creem.io.example/v1')).toBe('test');
    expect(modeOfBase('not a url')).toBe('test');
  });

  it('gives every provider its mode', () => {
    expect(creem('https://api.creem.io/v1').mode).toBe('live');
    expect(creem('https://test-api.creem.io/v1').mode).toBe('test');
    expect(new FakePayments({} as never, 'secret', 'http://localhost').mode).toBe('test');
    expect(new DisabledPayments().mode).toBeNull();
  });

  it.each(['test', 'sandbox', 'local'])('accepts %s in the test mode only', (mode) => {
    expect(modeVerdict('test', { mode })).toBe('ok');
    expect(modeVerdict('live', { mode })).toBe('mismatch');
  });

  it.each(['prod', 'production', 'live'])('accepts %s in the live mode only', (mode) => {
    expect(modeVerdict('live', { mode })).toBe('ok');
    expect(modeVerdict('test', { mode })).toBe('mismatch');
  });

  it.each<unknown>(['', 'TEST', 'staging', 1, true, { mode: 'test' }])(
    'treats any other value as a mismatch (%j)',
    (mode) => {
      expect(modeVerdict('test', { mode })).toBe('mismatch');
      expect(modeVerdict('live', { mode })).toBe('mismatch');
    },
  );

  it('reports a missing mode, and reads only the object itself', () => {
    expect(modeVerdict('test', {})).toBe('missing');
    expect(modeVerdict('live', { mode: null })).toBe('missing');
    expect(modeVerdict('live', { order: { mode: 'test' }, transaction: { mode: 'test' } })).toBe(
      'missing',
    );
  });
});
