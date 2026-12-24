import { deflateRawSync } from 'node:zlib';
import ExcelJS from 'exceljs';
import { describe, expect, it } from 'vitest';
import { readUpload, XLSX_LIMITS } from '../../src/modules/guests/import-files.js';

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
});

/** A zip as a hostile client would build it: the declared unpacked sizes are whatever it likes. */
function zip(files: Record<string, string>, declaredSize?: number): Buffer {
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const data = Buffer.from(content);
    const packed = deflateRawSync(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(declaredSize ?? data.length, 22);
    local.writeUInt16LE(name.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(8, 10);
    entry.writeUInt32LE(packed.length, 20);
    entry.writeUInt32LE(declaredSize ?? data.length, 24);
    entry.writeUInt16LE(name.length, 28);
    entry.writeUInt32LE(offset, 42);
    locals.push(local, Buffer.from(name), packed);
    central.push(entry, Buffer.from(name));
    offset += 30 + name.length + packed.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

const cell = (reference: string, text: string) =>
  `<c r="${reference}" t="inlineStr"><is><t>${text}</t></is></c>`;

function workbook(
  sheetData: string,
  extra = '',
  parts: Record<string, string> = {},
  size?: number,
) {
  return zip(
    {
      'xl/workbook.xml':
        '<workbook xmlns:r="r"><sheets><sheet name="a" sheetId="1" r:id="rId1"/></sheets></workbook>',
      'xl/_rels/workbook.xml.rels':
        '<Relationships><Relationship Id="rId1" Type="x/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
      'xl/worksheets/sheet1.xml': `<worksheet><sheetData>${sheetData}</sheetData>${extra}</worksheet>`,
      ...parts,
    },
    size,
  );
}

const oneRow = `<row r="1">${cell('A1', 'name')}</row>`;

describe('hostile spreadsheets', () => {
  it('counts what really comes out of the archive, not what it declares', async () => {
    const padded = workbook(`${oneRow}${' '.repeat(45 * 1024 * 1024)}`, '', {}, 100);
    expect(padded.length).toBeLessThan(200_000);
    await expect(readUpload(padded)).rejects.toMatchObject({ code: 'payload_too_large' });
  });

  it('does not fill in merged cells', async () => {
    const merged = workbook(oneRow, '<mergeCells><mergeCell ref="A1:B3000"/></mergeCells>');
    expect((await readUpload(merged)).rows).toEqual([['name']]);
  });

  it('never expands ranges covering the whole sheet', async () => {
    const all = 'A1:XFD1048576';
    const bomb = workbook(
      oneRow,
      `<mergeCells><mergeCell ref="${all}"/></mergeCells>` +
        `<dataValidations><dataValidation type="list" sqref="${all}"/></dataValidations>`,
    );
    expect((await readUpload(bomb)).rows).toEqual([['name']]);
  });

  it('stops a parse that runs out of time', async () => {
    await expect(
      readUpload(workbook(oneRow), { ...XLSX_LIMITS, timeoutMs: 1 }),
    ).rejects.toMatchObject({ code: 'payload_too_large' });
  });

  it('bounds what one long shared string may multiply into', async () => {
    const columns = Array.from(
      { length: 50 },
      (_, i) => `${i < 26 ? '' : 'A'}${'ABCDEFGHIJKLMNOPQRSTUVWXYZ'[i % 26]}`,
    );
    const data = Array.from({ length: 100 }, (_, row) => {
      const cells = columns.map((c) => `<c r="${c}${row + 1}" t="s"><v>0</v></c>`);
      return `<row r="${row + 1}">${cells.join('')}</row>`;
    }).join('');
    const sst = `<sst><si><t>${'a'.repeat(2000)}</t></si></sst>`;
    await expect(
      readUpload(workbook(data, '', { 'xl/sharedStrings.xml': sst })),
    ).rejects.toMatchObject({ code: 'payload_too_large' });
  });

  it('bounds the number of shared strings', async () => {
    const sst = `<sst>${'<si/>'.repeat(200_001)}</sst>`;
    await expect(
      readUpload(workbook(oneRow, '', { 'xl/sharedStrings.xml': sst })),
    ).rejects.toMatchObject({ code: 'payload_too_large' });
  });

  it('refuses document type declarations and rows beyond the limit', async () => {
    const typed = workbook(oneRow, '', {
      'xl/sharedStrings.xml': '<!DOCTYPE x [<!ENTITY a "aaaa">]><sst/>',
    });
    await expect(readUpload(typed)).rejects.toMatchObject({ code: 'unsupported_file' });
    const far = workbook(`<row r="1048576">${cell('A1048576', 'x')}</row>`);
    await expect(readUpload(far)).rejects.toMatchObject({ code: 'payload_too_large' });
  });

  it('reads prefixed names, entities, shared rich text and long numbers', async () => {
    const data =
      '<x:row r="2"><x:c r="B2" t="s"><x:v>0</x:v></x:c>' +
      '<x:c r="C2"><x:v>4.8600123456E10</x:v></x:c>' +
      `${cell('D2', 'A &amp; B&#0;&#x21;')}</x:row>`;
    const sst = '<sst><si><r><t>Ян </t></r><r><t>Коваль</t></r><rPh><t>yan</t></rPh></si></sst>';
    const table = await readUpload(workbook(data, '', { 'xl/sharedStrings.xml': sst }));
    expect(table.rows).toEqual([[], ['', 'Ян Коваль', '48600123456', 'A & B !']]);
  });
});
