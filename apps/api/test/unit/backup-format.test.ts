import { randomBytes } from 'node:crypto';
import { expect, it } from 'vitest';
import { dumpRows } from '../../src/modules/backup/dump.js';
import { Codec, digest, InvalidList, unfinished, verify } from '../../src/modules/backup/format.js';
import { input } from '../../src/modules/backup/input.js';
import { active, coverage } from '../../src/modules/backup/selection.js';

const stamp = '20300101T000000Z.123456789';
const secret = Buffer.concat([randomBytes(32), Buffer.from([0, 10, 255])]);
const encrypted = new Codec(secret);
const plain = new Codec(Buffer.alloc(0));
const key = 'weddings/w/site/p/600.webp';
const data = randomBytes(100);
const { entry, body } = encrypted.pack(key, data, new Date());
const list = unfinished(stamp, 'local', [entry]);
const dump = digest(data);
const journal = digest(Buffer.alloc(0));
const manifest = { ...list, kind: 'manifest' as const, dump, journal, gone: 0 };
const frame = (b: Buffer) => Buffer.concat([Buffer.from(String(b.length) + '\n'), b]);

it('round trips binary frames, rejects truncation and trailing bytes before a sweep', () => {
  const encoded = encrypted.encode(manifest);
  const wire = Buffer.concat([frame(secret), frame(encoded)]);
  expect(input(wire, 1).lists).toEqual([manifest]);
  expect(() => input(wire, 2)).toThrow(InvalidList);
  expect(() => input(wire.subarray(0, -1), 1)).toThrow(InvalidList);
  expect(() => input(wire, 0)).toThrow(InvalidList);
  expect(encoded.includes(key)).toBe(false);
  expect(encrypted.encode(manifest)).not.toEqual(encoded);
  expect(() => new Codec(randomBytes(32)).decode(encoded)).toThrow(InvalidList);
  expect(() => plain.decode(encoded)).toThrow(InvalidList);
  encoded[14] = encoded[14]! ^ 1;
  expect(() => encrypted.decode(encoded)).toThrow(InvalidList);
});

it('binds copies to random names even when the plaintext is identical', () => {
  expect(encrypted.unpack(entry, body)).toEqual(data);
  const other = encrypted.pack(key, data, new Date());
  expect(other.entry.copy).not.toBe(entry.copy);
  expect(() => encrypted.unpack(entry, other.body)).toThrow();
  expect(() => encrypted.unpack({ ...entry, sha256: journal.sha256 }, body)).toThrow();
  const damaged = Buffer.from(body);
  damaged[20] = damaged[20]! ^ 1;
  expect(() => encrypted.unpack(entry, damaged)).toThrow();
  expect(() => new Codec(randomBytes(32)).unpack(entry, body)).toThrow();
  expect(() => plain.unpack(entry, body)).toThrow();
});

it('checks plain lists, counts, paths, versions and destination', () => {
  expect(plain.decode(plain.encode(list))).toEqual(list);
  const changed = plain.encode(list).toString().replace('600.webp', '601.webp');
  expect(() => plain.decode(Buffer.from(changed))).toThrow();
  expect(() => encrypted.encode({ ...list, count: 0 })).toThrow();
  expect(() => encrypted.encode({ ...list, entries: [{ ...entry, copy: '../bad' }] })).toThrow();
  expect(() => encrypted.encode({ ...list, location: 'bucket' })).toThrow();
  expect(() => plain.encode(unfinished(stamp, 'bucket', []))).toThrow();
  expect(() => encrypted.decode(plain.encode(list))).toThrow();
});

it('binds the dump and original journal, accepts a newer journal and refuses unfinished work', () => {
  expect(verify(manifest, stamp, dump, stamp, journal)).toEqual(manifest);
  expect(verify(manifest, stamp, dump, '20300102T000000Z', dump)).toEqual(manifest);
  expect(() => verify(manifest, stamp, journal, stamp, journal)).toThrow();
  expect(() => verify(manifest, stamp, dump, stamp, dump)).toThrow();
  expect(() => verify(manifest, stamp, dump, '20291231T235959Z', journal)).toThrow();
  expect(() => verify(list, stamp, dump, stamp, journal)).toThrow();
});

const header =
  'COPY public."StoredFile" ("studioId", purpose, "deletedAt", "storageKey", "weddingId", "originalName", "expiresAt") FROM stdin;';
const row = ['\\N', 'site_photo', '\\N', key, 'w', 'a\\tb\\nc\\\\', '\\N'];
const sql = (values: string[]) =>
  ['-- preamble', header, values.join('\t'), '\\.', '-- done'].join('\n');

it('extracts COPY by name, decoding control, octal, hex, backslash and literal null escapes', () => {
  const values = [...row];
  values[4] = 'a\\t\\n\\r\\101\\x42\\\\N\\303\\251';
  expect(dumpRows(sql(values))[0]).toMatchObject({
    weddingId: 'a\t\n\rAB\\Né',
    studioId: null,
    storageKey: key,
  });
  expect(dumpRows(header + '\n\\.\n')).toEqual([]);
  for (const bad of [
    '',
    header,
    sql(row.slice(1)),
    sql(row).replace('purpose', 'name'),
    sql(row) + '\n' + sql(row),
  ]) {
    expect(() => dumpRows(bad)).toThrow();
  }
});

it('accepts only legitimate widths and formats in the exact folder, requiring both largest variants', () => {
  const rows = dumpRows(sql(row));
  const selected = active(rows);
  const folder = 'weddings/w/site/p/';
  expect([...selected.keys].sort()).toEqual(
    ['480.avif', '480.webp', '600.avif', '600.webp'].map((s) => folder + s),
  );
  expect(coverage(rows, [{ key }, { key: folder + '600.avif' }], selected)).toBe(0);
  expect(() => coverage(rows, [{ key }], selected)).toThrow();
  expect(coverage(rows, [{ key }], active([]))).toBe(1);
  for (const patch of [
    { weddingId: null },
    { purpose: 'export' },
    { deletedAt: 'now' },
    { expiresAt: 'later' },
  ]) {
    expect(active([{ ...rows[0]!, ...patch }]).keys.size).toBe(0);
  }
  expect(() => active([{ ...rows[0]!, weddingId: 'another' }])).toThrow();
});
