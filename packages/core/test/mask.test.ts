import { describe, expect, it } from 'vitest';
import { maskUrl } from '../src/mask.js';

const phones = [
  '0670013945',
  '67.123.45.67',
  '50.123.45.67',
  '22.123.45.67',
  '50.0.1234.56',
  '+ 683 4000',
  '+ 290 21234',
  '%2B%20%28%36%38%33%29%204000',
  '+1234567890123456',
  '067-001-39-45',
  '(067) 001 39 45',
  '067.001.39.45',
  '067/001/39/45',
  '501234567',
  '501 234 567',
  '501 234567',
  '501/+234/+567',
  '501%2f%2B234%2F%2b567',
  '1234-56-78-90',
  '501%2b234%2b567',
  '501.234.567',
  '+48 [501] 234-567',
  '+38 (067) 001-39-45',
  '+1 (415) 555-0123',
  '+123456789012345',
  '380+67+001+39+45',
  '%2b380%20%2867%29%20001%2D39%2d45',
  '%2B48%5B501%5d234%2F567',
  '501%2e234%2E567',
  '%30%36%37%30%30%31%33%39%34%35',
];

const surroundings = [
  ['', ''],
  ['', ' at start'],
  ['at end ', ''],
  ['mobile - ', ' - mobile'],
  ['before-', '-after'],
  ['Verify (', ' - mobile)'],
  ['(', ')'],
  ['[', ']'],
  ['"', '"'],
  ["'", "'"],
  [',', ','],
  ['/path/', '/next'],
  [':', ':'],
  ['abc', 'def'],
  ['phone=', 's'],
  ['phone=', ':12:34'],
  ['phone=', ':12:34.123'],
  ['/api/v1/', '/next'],
  ['phone=', '='],
  ['%22', '%22'],
  ['?number=', '&next=1'],
  ['HTTP/1.1 ', ' - mobile'],
] as const;

describe('phone masking', () => {
  it.each(phones)('masks %s independently of its surroundings', (phone) => {
    for (const [before, after] of surroundings) {
      const input = before + phone + after;
      expect(maskUrl(input), input).toBe(before + '[redacted]' + after);
    }
  });

  it.each([
    '/weddings/12345678-9abc-4def-8123-123456789012',
    '0193e5a0-0142-7234-8123-123456789012',
    'c12345678901234ab56789xyz',
    'deadbeef1234567890abcdef12345678',
    '0x1234567890abcdef',
    '2026-12-28',
    '2026-12-28 15:04:05.123',
    '2026-12-28T15:04:05.123456789+02:00',
    '15:04:05.123456789Z',
    '2001:db8:1234:5678::1',
    'v12.345.6789',
    'Chrome/131.0.6778.205',
    'HTTP/1.1 404 1234.567 ms',
    'status=200 duration=123.456ms',
    'elapsed=12345.6789s',
    'elapsed=123456789 ms',
    '12345678',
    '1234567890123456',
    '/path%20unchanged%3D%FF',
  ])('keeps %s readable', (input) => {
    expect(maskUrl(input)).toBe(input);
  });

  it('masks IPv4-shaped numbers in free text and URLs', () => {
    expect(maskUrl('http://127.0.0.1/path')).toBe('http://[redacted]/path');
    expect(maskUrl('1%2E1%2E1%2E1')).toBe('[redacted]');
    expect(maskUrl('192.168.100.200:8080')).toBe('[redacted]:8080');
    expect(maskUrl('::ffff:203.100.113.92')).toBe('::ffff:[redacted]');
  });

  it('keeps identifiers apart from phones and masks adjacent phones', () => {
    const id = '12345678-9abc-4def-8123-123456789012';
    expect(maskUrl('/' + id + '/501234567/next')).toBe('/' + id + '/[redacted]/next');
    expect(maskUrl('067-001-39-45 501 234 567')).toBe('[redacted]');
    expect(maskUrl('501234567/0670013945')).toBe('[redacted]');
  });

  it('handles hostile runs of separators, escapes and digits in bounded time', () => {
    const input = '1%20-(/'.repeat(100_000) + '%ff'.repeat(100_000) + 'tel:0670013945';
    const start = performance.now();
    expect(maskUrl(input).endsWith('tel:[redacted]')).toBe(true);
    expect(performance.now() - start).toBeLessThan(2000);
  });
});
