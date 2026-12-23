import { LIMITS } from '@wp/config/limits';
import { AppError } from '@wp/core/errors';
import { decodeText, detectDelimiter } from '@wp/core/guests/decode';
import { parse } from 'csv-parse/sync';
import ExcelJS from 'exceljs';

export interface UploadedTable {
  source: 'csv' | 'xlsx';
  encoding: string | null;
  rows: string[][];
}

const MAX_COLUMNS = 60;
const MAX_CELL = 2000;
/** A spreadsheet is a zip archive; this caps what it may expand to. */
const MAX_UNPACKED_BYTES = 40 * 1024 * 1024;

const tooLarge = () =>
  new AppError('payload_too_large', 'Too many rows', { maxRows: LIMITS.importMaxRows });

/** One header line is allowed on top of the row limit. */
function limit(rows: string[][]): string[][] {
  const trimmed = [...rows];
  while (trimmed.length > 0 && trimmed.at(-1)!.every((cell) => !cell.trim())) trimmed.pop();
  if (trimmed.length > LIMITS.importMaxRows + 1) throw tooLarge();
  return trimmed.map((row) => row.slice(0, MAX_COLUMNS).map((cell) => cell.slice(0, MAX_CELL)));
}

/** Adds up the sizes declared in the zip central directory without unpacking anything. */
function unpackedSize(buffer: Buffer): number {
  let total = 0;
  const signature = Buffer.from([0x50, 0x4b, 0x01, 0x02]);
  for (let at = buffer.indexOf(signature); at !== -1; at = buffer.indexOf(signature, at + 4)) {
    if (at + 28 > buffer.length) break;
    total += buffer.readUInt32LE(at + 24);
  }
  return total;
}

function cellText(value: ExcelJS.CellValue): string {
  if (value === null || value === undefined) return '';
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (typeof value !== 'object') return String(value);
  if ('richText' in value) return value.richText.map((part) => part.text).join('');
  if ('text' in value) return cellText(value.text as ExcelJS.CellValue);
  if ('result' in value) return cellText(value.result as ExcelJS.CellValue);
  return '';
}

async function readXlsx(buffer: Buffer): Promise<UploadedTable> {
  if (unpackedSize(buffer) > MAX_UNPACKED_BYTES) throw new AppError('payload_too_large');
  const workbook = new ExcelJS.Workbook();
  try {
    await workbook.xlsx.load(buffer as unknown as Parameters<typeof workbook.xlsx.load>[0]);
  } catch {
    throw new AppError('unsupported_file');
  }
  const sheet = workbook.worksheets.find((s) => s.actualRowCount > 0);
  if (!sheet) return { source: 'xlsx', encoding: null, rows: [] };
  if (sheet.actualRowCount > LIMITS.importMaxRows + 1) throw tooLarge();
  const rows: string[][] = [];
  sheet.eachRow((row, number) => {
    if (number > LIMITS.importMaxRows * 2) throw tooLarge();
    const cells: string[] = [];
    for (let column = 1; column <= Math.min(row.cellCount, MAX_COLUMNS); column += 1) {
      cells.push(cellText(row.getCell(column).value).trim());
    }
    // Keeps row numbers as the spreadsheet shows them.
    while (rows.length < number - 1) rows.push([]);
    rows.push(cells);
  });
  return { source: 'xlsx', encoding: null, rows: limit(rows) };
}

function readCsv(buffer: Buffer): UploadedTable {
  const { text, encoding } = decodeText(buffer);
  // A zero byte means this is not text at all.
  if (text.includes('\u0000')) throw new AppError('unsupported_file');
  let rows: string[][];
  try {
    rows = parse(text, {
      delimiter: detectDelimiter(text),
      relax_column_count: true,
      relax_quotes: true,
      trim: true,
      to: LIMITS.importMaxRows * 2,
    }) as string[][];
  } catch {
    throw new AppError('unsupported_file');
  }
  return { source: 'csv', encoding, rows: limit(rows) };
}

/** The content decides the format, not the file name. */
export async function readUpload(buffer: Buffer): Promise<UploadedTable> {
  const starts = (...bytes: number[]) => bytes.every((byte, i) => buffer[i] === byte);
  if (starts(0x50, 0x4b)) return readXlsx(buffer);
  // The legacy binary .xls container.
  if (starts(0xd0, 0xcf, 0x11, 0xe0)) throw new AppError('unsupported_file');
  return readCsv(buffer);
}
