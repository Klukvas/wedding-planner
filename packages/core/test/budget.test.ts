import { LIMITS } from '@wp/config/limits';
import { describe, expect, it } from 'vitest';
import {
  budgetTotals,
  DEFAULT_CATEGORIES,
  readAmount,
  sniffContract,
  vendorOutstanding,
} from '../src/budget/index.js';

/** A zip with empty stored entries: enough structure for the central directory to be read. */
function zip(names: string[]): Uint8Array {
  const chunks: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const name of names) {
    const local = Buffer.alloc(30 + name.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(name.length, 26);
    local.write(name, 30);
    const entry = Buffer.alloc(46 + name.length);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(name.length, 28);
    entry.writeUInt32LE(offset, 42);
    entry.write(name, 46);
    chunks.push(local);
    central.push(entry);
    offset += local.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(names.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...chunks, directory, end]));
}

const bytes = (...values: number[]) => Uint8Array.from(values);

describe('contract files', () => {
  it('are recognised by their content', () => {
    expect(sniffContract(Buffer.from('%PDF-1.7\n…'))).toBe('pdf');
    expect(sniffContract(bytes(0xff, 0xd8, 0xff, 0xe0))).toBe('jpg');
    expect(sniffContract(bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a))).toBe('png');
    expect(sniffContract(zip(['[Content_Types].xml', 'word/document.xml']))).toBe('docx');
  });

  it('refuses other archives, macros and markup', () => {
    expect(sniffContract(zip(['[Content_Types].xml', 'xl/workbook.xml']))).toBeNull();
    expect(
      sniffContract(zip(['[Content_Types].xml', 'word/document.xml', 'word/vbaProject.bin'])),
    ).toBeNull();
    expect(sniffContract(Buffer.from('<html><script>alert(1)</script>'))).toBeNull();
    expect(sniffContract(bytes(0x50, 0x4b, 0x03, 0x04))).toBeNull();
    expect(sniffContract(new Uint8Array())).toBeNull();
  });
});

describe('budget totals', () => {
  it('separates plan, spent, paid and promised', () => {
    const items = [
      { plannedMinor: 100_00, actualMinor: 120_00 },
      { plannedMinor: 50_00, actualMinor: null },
    ];
    const payments = [
      { amountMinor: 30_00, status: 'paid' as const },
      { amountMinor: 40_00, status: 'planned' as const },
      { amountMinor: 99_00, status: 'cancelled' as const },
    ];
    expect(budgetTotals(items, payments)).toEqual({
      plannedMinor: 150_00,
      actualMinor: 120_00,
      remainingMinor: 30_00,
      paidMinor: 30_00,
      scheduledMinor: 40_00,
    });
    expect(vendorOutstanding(50_00, payments)).toBe(20_00);
    expect(vendorOutstanding(10_00, payments)).toBe(0);
    expect(vendorOutstanding(null, payments)).toBeNull();
  });

  it('starts with the same categories in every language', () => {
    const counts = new Set(Object.values(DEFAULT_CATEGORIES).map((list) => list.length));
    expect(counts.size).toBe(1);
  });
});

describe('amount typed into a budget form', () => {
  it('is read, or says what is wrong with it', () => {
    expect(readAmount('12 500,50')).toEqual({ minor: 1_250_050 });
    expect(readAmount('20000000')).toEqual({ minor: LIMITS.maxAmountMinor });
    expect(readAmount('20000000.01')).toEqual({ error: 'too_large' });
    expect(readAmount('999999999')).toEqual({ error: 'too_large' });
    expect(readAmount('99999999999999999')).toEqual({ error: 'too_large' });
    expect(readAmount('дванадцять')).toEqual({ error: 'invalid' });
  });
});
