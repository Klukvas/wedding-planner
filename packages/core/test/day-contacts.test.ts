import { describe, expect, it } from 'vitest';
import {
  createDayContactSchema,
  deleteDayContactQuerySchema,
  updateDayContactSchema,
} from '../src/contracts/day-contacts.js';
import { contactPhone, sameResponsible } from '../src/timeline/index.js';

const requestId = crypto.randomUUID();
const manual = { requestId, source: 'manual', role: 'host', name: '  Host  ' };

describe('day contact fields', () => {
  it('accepts a name without a phone and normalises both national formats', () => {
    expect(createDayContactSchema.parse(manual)).toMatchObject({ name: 'Host' });
    expect(contactPhone('067 123 45 67', 'Europe/Kyiv')).toBe('+380671234567');
    expect(contactPhone('+38\u00a0(067)\u202f123‑45–67', 'Europe/Kyiv')).toBe('+380671234567');
    expect(contactPhone('600−123—456', 'Europe/Warsaw')).toBe('+48600123456');
    expect(contactPhone('600-123-456', 'Europe/Warsaw')).toBe('+48600123456');
    expect(contactPhone('+38 (067) 123.45.67', 'Europe/Kyiv')).toBe('+380671234567');
  });

  it.each([
    'tel:+380671234567',
    '+380671234567 ext 12',
    '123',
    '+380671234567;3',
    '0671234567\n',
    '067\t1234567',
    '+380671234567,4',
    '0'.repeat(33),
  ])('rejects unsafe input %j', (phone) => {
    expect(contactPhone(phone, 'Europe/Kyiv')).toBeNull();
    expect(createDayContactSchema.safeParse({ ...manual, phone }).success).toBe(false);
  });

  it.each([
    { requestId: undefined },
    { requestId: 'invalid' },
    { name: '  ' },
    { name: 'a'.repeat(162) },
    { arrivalTime: '24:00' },
    { role: 'unknown' },
    { privateNote: 'a'.repeat(2001) },
    { callFor: 'a'.repeat(301) },
    { company: 'a'.repeat(161) },
    { email: 'bad' },
    { guestId: 'other' },
    { source: 'vendor', vendorId: 'v' },
    { source: 'guest', guestId: 'g' },
  ])('refuses invalid or forged fields %o', (fields) => {
    expect(createDayContactSchema.safeParse({ ...manual, ...fields }).success).toBe(false);
  });

  it.each([
    { source: 'guest', guestId: 'g' },
    { source: 'vendor', vendorId: 'v' },
  ])('requires the displayed source fields for $source', (source) => {
    const body = {
      requestId,
      ...source,
      role: 'host',
      name: 'Host',
      ...(source.source === 'vendor' ? { sourceCompany: null } : {}),
    };
    expect(
      createDayContactSchema.safeParse({ ...body, name: undefined, phoneE164: null }).success,
    ).toBe(false);
    if (source.source === 'vendor') {
      expect(
        createDayContactSchema.safeParse({ ...body, sourceCompany: undefined, phoneE164: null })
          .success,
      ).toBe(false);
    }
    expect(createDayContactSchema.safeParse(body).success).toBe(false);
    for (const phoneE164 of [null, '+380671234567']) {
      expect(createDayContactSchema.parse({ ...body, phoneE164 })).toMatchObject({ phoneE164 });
    }
    expect(createDayContactSchema.safeParse({ ...body, phoneE164: '0671234567' }).success).toBe(
      false,
    );
  });

  it('requires versions and never permits a source reassignment', () => {
    for (const patch of [
      {},
      { confirmActiveShare: true },
      { guestId: 'g' },
      { vendorId: 'v' },
      { sourcePhone: 'x' },
      { sortOrder: 10001 },
    ]) {
      expect(updateDayContactSchema.safeParse({ version: 0, ...patch }).success).toBe(false);
    }
    expect(updateDayContactSchema.safeParse({ name: 'Host' }).success).toBe(false);
    for (const version of ['', '-1', '1.1', undefined]) {
      expect(deleteDayContactQuerySchema.safeParse({ version }).success).toBe(false);
    }
    expect(deleteDayContactQuerySchema.parse({ version: '0' })).toEqual({ version: 0 });
  });

  it('compares text only for two unlinked items', () => {
    const text = { responsible: 'A', responsibleContactId: null };
    const linked = { ...text, responsibleContactId: 'a' };
    expect(sameResponsible(text, text)).toBe(true);
    expect(sameResponsible(text, linked)).toBe(false);
    expect(sameResponsible(linked, { ...linked, responsibleContactId: 'b' })).toBe(false);
    expect(sameResponsible(linked, { ...linked, responsible: 'B' })).toBe(true);
  });
});
