// Reads the cell text of the first non-empty sheet of an uploaded workbook. It runs in a worker
// with heap and time limits, because the file is hostile until proven otherwise: only the parts
// needed for the text are unpacked, against a real byte budget, and nothing that describes
// ranges (merges, validations, defined names) is expanded. Only node: imports, so the file
// also runs from source with type stripping.
import { parentPort, workerData } from 'node:worker_threads';
import { inflateRawSync } from 'node:zlib';

export interface XlsxJob {
  file: Uint8Array;
  maxUnpackedBytes: number;
  maxRows: number;
  maxColumns: number;
  maxCell: number;
}

export type XlsxResult = { rows: string[][] } | { error: 'unsupported_file' | 'payload_too_large' };

class TooLarge extends Error {}

const fail = (): never => {
  throw new Error('unreadable workbook');
};

// The heap limit of a worker is only a backstop (--max-old-space-size overrides it, and one
// large allocation can abort the process), so what is kept in memory is bounded here.
const MAX_ENTRIES = 2000;
const MAX_TAG = 16 * 1024;
const MAX_STRINGS = 200_000;
/** Characters of all cells together: one long shared string may be referenced by every cell. */
const MAX_TEXT = 4_000_000;

/** A zip reader that believes no declared size: inflating stops at the remaining budget. */
function openZip(buffer: Buffer, budget: number) {
  const end = buffer.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (end < 0) fail();
  const count = buffer.readUInt16LE(end + 10);
  if (count > MAX_ENTRIES) throw new TooLarge();
  const entries = new Map<string, { method: number; size: number; header: number }>();
  let at = buffer.readUInt32LE(end + 16);
  for (let i = 0; i < count; i += 1) {
    if (buffer.readUInt32LE(at) !== 0x02014b50) fail();
    const nameLength = buffer.readUInt16LE(at + 28);
    entries.set(buffer.toString('utf8', at + 46, at + 46 + nameLength), {
      method: buffer.readUInt16LE(at + 10),
      size: buffer.readUInt32LE(at + 20),
      header: buffer.readUInt32LE(at + 42),
    });
    at += 46 + nameLength + buffer.readUInt16LE(at + 30) + buffer.readUInt16LE(at + 32);
  }

  let left = budget;
  return (name: string): string | null => {
    const entry = entries.get(name);
    if (!entry) return null;
    if (buffer.readUInt32LE(entry.header) !== 0x04034b50) fail();
    const start =
      entry.header +
      30 +
      buffer.readUInt16LE(entry.header + 26) +
      buffer.readUInt16LE(entry.header + 28);
    const packed = buffer.subarray(start, start + entry.size);
    let bytes: Buffer;
    if (entry.method === 8) {
      try {
        bytes = inflateRawSync(packed, { maxOutputLength: Math.max(1, left) });
      } catch (error) {
        if ((error as { code?: string }).code === 'ERR_BUFFER_TOO_LARGE') throw new TooLarge();
        throw error;
      }
    } else {
      bytes = entry.method === 0 ? packed : fail();
    }
    if (bytes.length > left) throw new TooLarge();
    left -= bytes.length;
    const utf16 = bytes[0] === 0xff && bytes[1] === 0xfe;
    return new TextDecoder(utf16 ? 'utf-16le' : 'utf-8').decode(bytes);
  };
}

interface Handlers {
  open?(name: string, tag: string): void;
  close?(name: string): void;
  text?(value: string): void;
}

const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

const decode = (value: string): string =>
  value.replace(/&(#x[0-9a-fA-F]{1,6}|#\d{1,7}|amp|lt|gt|quot|apos);/g, (all, code: string) => {
    if (!code.startsWith('#')) return NAMED[code]!;
    const point = code[1] === 'x' ? parseInt(code.slice(2), 16) : Number(code.slice(1));
    return point <= 0x10ffff ? String.fromCodePoint(point) : all;
  });

const localName = (name: string) => name.slice(name.indexOf(':') + 1);

/** Where the tag that starts at `from` ends; ">" may stand inside a quoted attribute. */
function tagEnd(xml: string, from: number): number {
  for (let i = from + 1; i < xml.length && i - from <= MAX_TAG; i += 1) {
    const char = xml[i];
    if (char === '>') return i;
    if (char === '"' || char === "'") {
      i = xml.indexOf(char, i + 1);
      if (i < 0) break;
    }
  }
  return fail();
}

/** The subset of XML that workbooks use. A DOCTYPE, and with it custom entities, is refused. */
function scan(xml: string, on: Handlers): void {
  const past = (marker: string, from: number) => {
    const found = xml.indexOf(marker, from);
    return found < 0 ? fail() : found;
  };
  let at = 0;
  while (at < xml.length) {
    const lt = xml.indexOf('<', at);
    if (lt !== at) on.text?.(decode(xml.slice(at, lt < 0 ? xml.length : lt)));
    if (lt < 0) return;
    if (xml.startsWith('<!--', lt)) {
      at = past('-->', lt + 4) + 3;
    } else if (xml.startsWith('<![CDATA[', lt)) {
      const stop = past(']]>', lt + 9);
      on.text?.(xml.slice(lt + 9, stop));
      at = stop + 3;
    } else {
      if (xml.startsWith('<!', lt)) fail();
      const gt = tagEnd(xml, lt);
      const tag = xml.slice(lt + 1, gt);
      at = gt + 1;
      if (tag.startsWith('?')) continue;
      if (tag.startsWith('/')) {
        on.close?.(localName(tag.slice(1).trim()));
        continue;
      }
      const name = localName(/^[^\s/]*/.exec(tag)![0]);
      on.open?.(name, tag);
      if (tag.endsWith('/')) on.close?.(name);
    }
  }
}

function attributes(tag: string): Map<string, string> {
  const found = new Map<string, string>();
  for (const match of tag.matchAll(/\s([^\s=/]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
    found.set(match[1]!, decode(match[2] ?? match[3] ?? ''));
  }
  return found;
}

/** The text runs of a string item; phonetic hints (rPh) are not part of the value. */
function textCollector(maxCell: number) {
  let value = '';
  let inText = false;
  let phonetic = false;
  return {
    reset: () => (value = ''),
    value: () => value,
    open(name: string) {
      if (name === 't') inText = true;
      if (name === 'rPh') phonetic = true;
    },
    close(name: string) {
      if (name === 't') inText = false;
      if (name === 'rPh') phonetic = false;
    },
    text(part: string) {
      if (inText && !phonetic && value.length < maxCell) value += part.slice(0, maxCell);
    },
  };
}

function sharedStrings(xml: string, maxCell: number): string[] {
  const items: string[] = [];
  const item = textCollector(maxCell);
  scan(xml, {
    open: (name) => (name === 'si' ? item.reset() : item.open(name)),
    close(name) {
      if (name !== 'si') item.close(name);
      else if (items.push(item.value()) > MAX_STRINGS) throw new TooLarge();
    },
    text: item.text,
  });
  return items;
}

const columnOf = (reference: string): number => {
  let column = 0;
  for (const char of /^[A-Z]{0,4}/.exec(reference)![0]) {
    column = column * 26 + char.charCodeAt(0) - 64;
  }
  return column - 1;
};

function sheetRows(xml: string, shared: string[], job: XlsxJob): string[][] {
  const rows: string[][] = [];
  let filled = 0;
  let textLeft = MAX_TEXT;
  let number = 0;
  let cells: string[] = [];
  let column = -1;
  let type = 'n';
  let raw = '';
  let inValue = false;
  const inline = textCollector(job.maxCell);

  const cellValue = (): string => {
    if (type === 'inlineStr') return inline.value();
    if (type === 's') return (raw && shared[Number(raw)]) || '';
    if (type === 'str') return raw;
    if (type === 'b') return raw === '1' ? 'true' : raw === '0' ? 'false' : '';
    if (type === 'e') return '';
    if (type === 'd') return raw.slice(0, 10);
    // Long numbers (phones) may be stored in exponent form.
    return raw && Number.isFinite(Number(raw)) ? String(Number(raw)) : raw;
  };

  scan(xml, {
    open(name, tag) {
      if (name === 'row') {
        const given = Number(attributes(tag).get('r'));
        number = Number.isInteger(given) && given > 0 ? given : number + 1;
        cells = [];
        column = -1;
      } else if (name === 'c') {
        const found = attributes(tag);
        const reference = found.get('r');
        column = reference ? columnOf(reference) : column + 1;
        type = found.get('t') ?? 'n';
        raw = '';
        inline.reset();
      } else if (name === 'v') inValue = true;
      else inline.open(name);
    },
    text(part) {
      if (inValue && raw.length < job.maxCell) raw += part.slice(0, job.maxCell);
      else inline.text(part);
    },
    close(name) {
      if (name === 'v') inValue = false;
      else if (name === 'c') {
        if (column < 0 || column >= job.maxColumns) return;
        const value = cellValue().trim();
        if (!value) return;
        while (cells.length < column) cells.push('');
        const kept = value.slice(0, job.maxCell);
        cells[column] = kept;
        textLeft -= kept.length;
        if (textLeft < 0) throw new TooLarge();
      } else if (name === 'row') {
        // Rows that only carry formatting do not count.
        if (cells.length === 0) return;
        filled += 1;
        if (filled > job.maxRows + 1 || number > job.maxRows * 2) throw new TooLarge();
        // Keeps row numbers as the spreadsheet shows them.
        while (rows.length < number - 1) rows.push([]);
        rows[number - 1] = cells;
        cells = [];
      } else inline.close(name);
    },
  });
  return rows;
}

/** Sheet parts in workbook order, and the shared strings part. */
function parts(workbook: string, relations: string) {
  const targets = new Map<string, string>();
  let strings = 'xl/sharedStrings.xml';
  const path = (target: string) =>
    target.startsWith('/') ? target.slice(1) : `xl/${target.replace(/^\.\//, '')}`;
  scan(relations, {
    open(name, tag) {
      if (name !== 'Relationship' || targets.size >= MAX_ENTRIES) return;
      const found = attributes(tag);
      const target = path(found.get('Target') ?? '');
      targets.set(found.get('Id') ?? '', target);
      if (found.get('Type')?.endsWith('/sharedStrings')) strings = target;
    },
  });
  const sheets: string[] = [];
  scan(workbook, {
    open(name, tag) {
      if (name !== 'sheet') return;
      for (const [key, value] of attributes(tag)) {
        const target = key.endsWith(':id') ? targets.get(value) : undefined;
        if (target && sheets.length < MAX_ENTRIES) sheets.push(target);
      }
    },
  });
  return { sheets, strings };
}

export function readWorkbook(job: XlsxJob): string[][] {
  const { buffer, byteOffset, byteLength } = job.file;
  const read = openZip(Buffer.from(buffer, byteOffset, byteLength), job.maxUnpackedBytes);
  const workbook = read('xl/workbook.xml') ?? fail();
  const { sheets, strings } = parts(workbook, read('xl/_rels/workbook.xml.rels') ?? fail());
  if (sheets.length === 0) fail();
  const stored = read(strings);
  const shared = stored ? sharedStrings(stored, job.maxCell) : [];
  for (const name of sheets) {
    const rows = sheetRows(read(name) ?? fail(), shared, job);
    if (rows.length > 0) return rows;
  }
  return [];
}

if (parentPort) {
  let result: XlsxResult;
  try {
    result = { rows: readWorkbook(workerData as XlsxJob) };
  } catch (error) {
    result = { error: error instanceof TooLarge ? 'payload_too_large' : 'unsupported_file' };
  }
  parentPort.postMessage(result);
}
