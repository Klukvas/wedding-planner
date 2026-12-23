import { readdirSync, readFileSync } from 'node:fs';
import { brotliDecompressSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import {
  CABINET_FONTS,
  FONT_DIR,
  FONT_PAIRS,
  FONT_WHITELIST,
  REQUIRED_GLYPHS,
  type FontFile,
} from '../fonts.js';
import { fromRoot } from '../paths.js';

const KNOWN_TAGS = (
  'cmap head hhea hmtx maxp name OS/2 post cvt fpgm glyf loca prep CFF VORG EBDT EBLC gasp hdmx ' +
  'kern LTSH PCLT VDMX vhea vmtx BASE GDEF GPOS GSUB EBSC JSTF MATH CBDT CBLC COLR CPAL SVG sbix ' +
  'acnt avar bdat bloc bsln cvar fdsc feat fmtx fvar gvar hsty just lcar mort morx opbd prop trak ' +
  'Zapf Silf Glat Gloc Feat Sill'
).split(' ');

/** The cmap table of a WOFF2 file: the tables follow the directory in one Brotli stream. */
function cmapOf(path: string): Buffer {
  const file = readFileSync(path);
  expect(file.toString('latin1', 0, 4)).toBe('wOF2');
  const tableCount = file.readUInt16BE(12);
  const compressedSize = file.readUInt32BE(20);
  let at = 48;

  const base128 = (): number => {
    let value = 0;
    for (;;) {
      const byte = file[at++]!;
      value = value * 128 + (byte & 0x7f);
      if (!(byte & 0x80)) return value;
    }
  };

  let offset = 0;
  let cmap: { offset: number; length: number } | undefined;
  for (let index = 0; index < tableCount; index++) {
    const flags = file[at++]!;
    const known = flags & 0x3f;
    let tag = KNOWN_TAGS[known];
    if (known === 0x3f) {
      tag = file.toString('latin1', at, at + 4);
      at += 4;
    }
    const version = flags >> 6;
    const original = base128();
    const outlines = tag === 'glyf' || tag === 'loca';
    const transformed = outlines ? version !== 3 : version !== 0;
    const length = transformed ? base128() : original;
    if (tag === 'cmap') cmap = { offset, length };
    offset += length;
  }
  const data = brotliDecompressSync(file.subarray(at, at + compressedSize));
  return data.subarray(cmap!.offset, cmap!.offset + cmap!.length);
}

/** Code points with a real glyph, from the Unicode subtables (formats 4 and 12). */
function codePoints(cmap: Buffer): Set<number> {
  const found = new Set<number>();
  const records = cmap.readUInt16BE(2);
  for (let index = 0; index < records; index++) {
    const start = cmap.readUInt32BE(4 + index * 8 + 4);
    const format = cmap.readUInt16BE(start);
    if (format === 4) {
      const segments = cmap.readUInt16BE(start + 6) / 2;
      const ends = start + 14;
      const starts = ends + segments * 2 + 2;
      const deltas = starts + segments * 2;
      const ranges = deltas + segments * 2;
      for (let s = 0; s < segments; s++) {
        const first = cmap.readUInt16BE(starts + s * 2);
        const last = cmap.readUInt16BE(ends + s * 2);
        const delta = cmap.readInt16BE(deltas + s * 2);
        const rangeOffset = cmap.readUInt16BE(ranges + s * 2);
        for (let code = first; code <= last && code !== 0xffff; code++) {
          let glyph = (code + delta) & 0xffff;
          if (rangeOffset) {
            glyph = cmap.readUInt16BE(ranges + s * 2 + rangeOffset + (code - first) * 2);
            if (glyph) glyph = (glyph + delta) & 0xffff;
          }
          if (glyph) found.add(code);
        }
      }
    } else if (format === 12) {
      const groups = cmap.readUInt32BE(start + 12);
      for (let g = 0; g < groups; g++) {
        const record = start + 16 + g * 12;
        const last = cmap.readUInt32BE(record + 4);
        for (let code = cmap.readUInt32BE(record); code <= last; code++) found.add(code);
      }
    }
  }
  return found;
}

const inRange = (unicodeRange: string, code: number): boolean =>
  unicodeRange.split(',').some((part) => {
    const [from, to] = part.slice(2).split('-');
    return code >= parseInt(from!, 16) && code <= parseInt(to ?? from!, 16);
  });

const cache = new Map<string, Set<number>>();
const glyphs = (file: FontFile) => {
  let set = cache.get(file.path);
  if (!set) cache.set(file.path, (set = codePoints(cmapOf(fromRoot(file.path)))));
  return set;
};

describe('committed fonts', () => {
  const styles = FONT_WHITELIST.flatMap((family) =>
    [...new Set(family.files.map((f) => `${f.weight} ${f.style}`))].map((style) => ({
      name: `${family.family} ${style}`,
      files: family.files.filter((f) => `${f.weight} ${f.style}` === style),
    })),
  );

  // A glyph counts only if the browser would pick the file (unicode-range) and finds it there.
  it.each(styles)('$name covers Ukrainian, Polish and the apostrophe', ({ files }) => {
    const missing = [...REQUIRED_GLYPHS].filter((char) => {
      const code = char.codePointAt(0)!;
      return !files.some((file) => inRange(file.unicodeRange, code) && glyphs(file).has(code));
    });
    expect(missing).toEqual([]);
  });

  it('are exactly the files the whitelist names', () => {
    const listed = FONT_WHITELIST.flatMap((family) => family.files.map((f) => f.path)).sort();
    const stored = readdirSync(fromRoot(FONT_DIR))
      .map((name) => `${FONT_DIR}/${name}`)
      .sort();
    expect(stored).toEqual(listed);
  });

  it('back all twelve invitation pairs and the cabinet', () => {
    const keys = new Set<string>(FONT_WHITELIST.map((family) => family.key));
    expect(FONT_PAIRS).toHaveLength(12);
    for (const pair of FONT_PAIRS) {
      expect(keys.has(pair.display) && keys.has(pair.text), `pair ${pair.id}`).toBe(true);
    }
    for (const key of CABINET_FONTS) expect(keys.has(key)).toBe(true);
  });
});
