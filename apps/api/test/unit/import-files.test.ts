import ExcelJS from 'exceljs';
import { describe, expect, it } from 'vitest';
import { readUpload } from '../../src/modules/guests/import-files.js';

describe('uploaded guest lists', () => {
  it('reads quoted CSV with a detected delimiter', async () => {
    const table = await readUpload(Buffer.from('\uFEFFname;note\r\n"Іван; старший";"a ""b"""\r\n'));
    expect(table).toEqual({
      source: 'csv',
      encoding: 'utf-8',
      rows: [
        ['name', 'note'],
        ['Іван; старший', 'a "b"'],
      ],
    });
  });

  it('keeps spreadsheet row numbers and cell text', async () => {
    const book = new ExcelJS.Workbook();
    const sheet = book.addWorksheet('a');
    sheet.getCell('A1').value = 'name';
    sheet.getCell('A3').value = { richText: [{ text: 'Ян ' }, { text: 'Коваль' }] };
    sheet.getCell('B3').value = { formula: '1+1', result: 2 };
    const table = await readUpload(Buffer.from(await book.xlsx.writeBuffer()));
    expect(table.rows).toEqual([['name'], [], ['Ян Коваль', '2']]);
  });

  it('refuses what is not a list', async () => {
    await expect(readUpload(Buffer.from([0x89, 0x50, 0, 0, 1]))).rejects.toMatchObject({
      code: 'unsupported_file',
    });
    await expect(readUpload(Buffer.from('PK not a workbook'))).rejects.toMatchObject({
      code: 'unsupported_file',
    });
    await expect(readUpload(Buffer.from('x\n'.repeat(2100)))).rejects.toMatchObject({
      code: 'payload_too_large',
    });
  });

  it('refuses an archive that would expand too far', async () => {
    // A central directory entry claiming 200 MB for one member.
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt32LE(200 * 1024 * 1024, 24);
    const bomb = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), entry]);
    await expect(readUpload(bomb)).rejects.toMatchObject({ code: 'payload_too_large' });
  });
});
