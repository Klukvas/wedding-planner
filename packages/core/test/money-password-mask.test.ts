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
    ['/i/Ab12Cd34?x=1', '/i/[redacted]?x=1'],
    ['https://host/t/SECRET', 'https://host/t/[redacted]'],
    ['/find/slug123/search?q=Olena', '/find/[redacted]/search?q=[redacted]'],
    ['/en/reset?token=abc.def', '/en/reset?token=[redacted]'],
    ['/api/v1/finder/slug123', '/api/v1/finder/[redacted]'],
    ['/unsubscribe/1.h1.mac', '/unsubscribe/[redacted]'],
    ['/api/v1/weddings/w1/guests', '/api/v1/weddings/w1/guests'],
  ])('%s', (input, expected) => {
    expect(maskUrl(input)).toBe(expected);
  });
});
