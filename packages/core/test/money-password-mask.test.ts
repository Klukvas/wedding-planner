import { describe, expect, it } from 'vitest';
import { maskUrl } from '../src/mask.js';
import { addMoney, formatMoney, money, parseAmount } from '../src/money.js';
import { hashPassword, verifyPassword } from '../src/password.js';

describe('money', () => {
  it('keeps minor units and refuses mixed currencies', () => {
    expect(addMoney(money(150, 'PLN'), money(250, 'PLN'))).toEqual(money(400, 'PLN'));
    expect(() => addMoney(money(1, 'PLN'), money(1, 'UAH'))).toThrow(RangeError);
    expect(() => money(1.5, 'USD')).toThrow(RangeError);
  });

  it('parses typed amounts', () => {
    expect(parseAmount('1 250,5')).toBe(125_050);
    expect(parseAmount('999')).toBe(99_900);
    expect(parseAmount('-1')).toBeNull();
    expect(parseAmount('1.234')).toBeNull();
    expect(formatMoney(money(3900, 'USD'), 'en')).toBe('$39');
  });
});

describe('passwords', () => {
  it('verifies only the right password against a salted hash', async () => {
    const stored = await hashPassword('correct horse battery');
    expect(stored).not.toContain('correct');
    expect(await verifyPassword('correct horse battery', stored)).toBe(true);
    expect(await verifyPassword('wrong horse battery', stored)).toBe(false);
    expect(await verifyPassword('x', 'garbage')).toBe(false);
  });
});

describe('log masking', () => {
  it.each([
    ['/12345678-9abc-4def-8123-123456789012', '/12345678-9abc-4def-8123-123456789012'],
    ['/T/SECRET', '/T/[redacted]'],
    ['/Public/TIMELINE-SHARES/SECRET', '/Public/TIMELINE-SHARES/[redacted]'],
    ['/Find/SECRET?Search=Olena Smith&x=1', '/Find/[redacted]?Search=[redacted]&x=1'],
    ['/contacts/+38 (067) 001-39-45', '/contacts/[redacted]'],
    ['/contacts/+38[067]001-39-45', '/contacts/[redacted]'],
    ['/contacts/%2b38%5B067%5D001-39-45', '/contacts/[redacted]'],
    ['/contacts?phone=%2B380+67+001+39+45', '/contacts?phone=[redacted]'],
    ['/contacts/067-0013945', '/contacts/[redacted]'],
    ['/contacts/%30%36%37%30%30%31%33%39%34%35', '/contacts/[redacted]'],
    ['/contacts/067-001-39-45', '/contacts/[redacted]'],
    ['/contacts/(067) 001 39 45', '/contacts/[redacted]'],
    ['/contacts/%2B%33%38%30%20%2867%29%20001%2D39%2D45', '/contacts/[redacted]'],
    [
      '/2026-12-28/12345678-1234-4123-a123-123456789012',
      '/2026-12-28/12345678-1234-4123-a123-123456789012',
    ],
    ['/i/Ab12Cd34?x=1', '/i/[redacted]?x=1'],
    ['https://host/t/SECRET', 'https://host/t/[redacted]'],
    ['/find/slug123/search?q=Olena', '/find/[redacted]/search?q=[redacted]'],
    ['/en/reset?token=abc.def', '/en/reset?token=[redacted]'],
    ['/api/v1/finder/slug123', '/api/v1/finder/[redacted]'],
    ['/unsubscribe/1.h1.mac', '/unsubscribe/[redacted]'],
    ['/api/v1/weddings/w1/guests', '/api/v1/weddings/w1/guests'],
    ['/contacts/+1234567/%2B123456789012345', '/contacts/[redacted]/[redacted]'],
    ['/contacts/%2b380670013945', '/contacts/[redacted]'],
    ['/123456789012/+123456/+1234567890123456', '/[redacted]/+123456/[redacted]'],
  ])('%s', (input, expected) => {
    expect(maskUrl(input)).toBe(expected);
  });
});
