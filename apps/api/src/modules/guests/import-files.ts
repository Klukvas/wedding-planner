import { Worker } from 'node:worker_threads';
import { LIMITS } from '@wp/config/limits';
import { cleanText } from '@wp/core/contracts/common';
import { AppError } from '@wp/core/errors';
import { decodeText, detectDelimiter } from '@wp/core/guests/decode';
import { parse } from 'csv-parse/sync';
import { heavyWork } from '../../infra/heavy-work.js';
import type { XlsxJob, XlsxResult } from './xlsx.worker.js';

export interface UploadedTable {
  source: 'csv' | 'xlsx';
  encoding: string | null;
  rows: string[][];
}

const MAX_COLUMNS = 60;
const MAX_CELL = 2000;

export interface XlsxLimits {
  /** Bytes a workbook may really expand to, counted while unpacking. */
  unpackedBytes: number;
  heapMb: number;
  timeoutMs: number;
}

export const XLSX_LIMITS: XlsxLimits = {
  unpackedBytes: 40 * 1024 * 1024,
  heapMb: 256,
  timeoutMs: 15_000,
};

const tooLarge = () =>
  new AppError('payload_too_large', 'Too many rows', { maxRows: LIMITS.importMaxRows });

/** One header line is allowed on top of the row limit. */
function limit(rows: string[][]): string[][] {
  const trimmed = [...rows];
  while (trimmed.length > 0 && trimmed.at(-1)!.every((cell) => !cell.trim())) trimmed.pop();
  if (trimmed.length > LIMITS.importMaxRows + 1) throw tooLarge();
  return trimmed.map((row) =>
    row.slice(0, MAX_COLUMNS).map((cell) => cleanText(cell).slice(0, MAX_CELL)),
  );
}

// Source files run directly in tests, built ones in production.
const workerFile = `./xlsx.worker.${import.meta.url.endsWith('.ts') ? 'ts' : 'js'}`;

function parseXlsx(buffer: Buffer, limits: XlsxLimits): Promise<XlsxResult> {
  const file = new Uint8Array(buffer);
  const job: XlsxJob = {
    file,
    maxUnpackedBytes: limits.unpackedBytes,
    maxRows: LIMITS.importMaxRows,
    maxColumns: MAX_COLUMNS,
    maxCell: MAX_CELL,
  };
  const worker = new Worker(new URL(workerFile, import.meta.url), {
    workerData: job,
    transferList: [file.buffer],
    resourceLimits: { maxOldGenerationSizeMb: limits.heapMb, maxYoungGenerationSizeMb: 16 },
  });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      resolve({ error: 'payload_too_large' });
      void worker.terminate();
    }, limits.timeoutMs);
    worker.once('message', resolve);
    worker.once('error', (error: NodeJS.ErrnoException) => {
      if (error.code === 'ERR_WORKER_OUT_OF_MEMORY') resolve({ error: 'payload_too_large' });
      else reject(error);
    });
    worker.once('exit', () => {
      clearTimeout(timer);
      // No effect if a result has arrived already.
      reject(new Error('Spreadsheet reader stopped without a result'));
    });
  });
}

async function readXlsx(buffer: Buffer, limits: XlsxLimits): Promise<UploadedTable> {
  // The reader's heap may grow to heapMb, so it waits its turn with the pictures.
  const result = await heavyWork(() => parseXlsx(buffer, limits));
  if ('error' in result) {
    throw result.error === 'payload_too_large' ? tooLarge() : new AppError(result.error);
  }
  return { source: 'xlsx', encoding: null, rows: limit(result.rows) };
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
export async function readUpload(
  buffer: Buffer,
  xlsx: XlsxLimits = XLSX_LIMITS,
): Promise<UploadedTable> {
  const starts = (...bytes: number[]) => bytes.every((byte, i) => buffer[i] === byte);
  if (starts(0x50, 0x4b)) return readXlsx(buffer, xlsx);
  // The legacy binary .xls container.
  if (starts(0xd0, 0xcf, 0x11, 0xe0)) throw new AppError('unsupported_file');
  return readCsv(buffer);
}
