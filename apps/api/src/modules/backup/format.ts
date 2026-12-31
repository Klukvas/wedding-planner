import {
  createCipheriv,
  createDecipheriv,
  createHash,
  hkdfSync,
  randomBytes,
  randomUUID,
} from 'node:crypto';
import { z } from 'zod';
import { isUpload } from './selection.js';

export const FORMAT = 1;
export const MAX_LIST_BYTES = 64 * 1024 ** 2;
export const MAX_JOURNAL_BYTES = 16 * 1024 ** 2;
export class InvalidList extends Error {}
export class NoRoom extends Error {}
export class OutOfTime extends Error {}

export const stamp = z.string().regex(/^\d{8}T\d{6}Z(?:\.\d{1,9})?$/);
export class DumpMismatch extends InvalidList {}
export class JournalMismatch extends InvalidList {
  constructor(id: string) {
    super('List does not match journal-' + stamp.parse(id) + '.jsonl');
  }
}
const size = z.int().nonnegative();
export const facts = z.strictObject({ bytes: size, sha256: z.string().regex(/^[a-f0-9]{64}$/) });
export const copyName = /^files\/\d{8}\/[a-f0-9]{32}$/;
const entry = facts.extend({
  key: z.string().refine(isUpload),
  copy: z.string().regex(copyName),
  storedAt: z.iso.datetime(),
  versionId: z.string().min(1).optional(),
});
const common = z.strictObject({
  format: z.literal(FORMAT),
  stamp,
  location: z.enum(['local', 'bucket']),
  entries: z.array(entry),
  count: size,
  bytes: size,
});
const schema = z.discriminatedUnion('kind', [
  common.extend({ kind: z.literal('unfinished') }),
  common.extend({
    kind: z.literal('manifest'),
    dump: facts,
    journal: facts,
    gone: size,
    // Required files of active rows that live storage lacked. Written only when there are any,
    // so a whole set stays readable by releases that do not know the field, and an incomplete
    // one is refused by them instead of restored as if whole.
    absent: z.array(z.string().refine(isUpload)).min(1).optional(),
  }),
]);
export type Entry = z.infer<typeof entry>;
export type List = z.infer<typeof schema>;
export type Manifest = Extract<List, { kind: 'manifest' }>;
export type Facts = z.infer<typeof facts>;

function checksumOf(json: string) {
  return createHash('sha256').update(json).digest('hex');
}

export function digest(data: Buffer): Facts {
  return { bytes: data.length, sha256: createHash('sha256').update(data).digest('hex') };
}

export function unfinished(id: string, location: List['location'], entries: Entry[]): List {
  return {
    format: FORMAT,
    kind: 'unfinished',
    stamp: id,
    location,
    entries,
    count: entries.length,
    bytes: entries.reduce((sum, e) => sum + e.bytes, 0),
  };
}

function validate(value: unknown, encrypted: boolean): List {
  const list = schema.parse(value);
  const bucket = list.location === 'bucket';
  const keys = new Set(list.entries.map((e) => e.key));
  const absent = list.kind === 'manifest' ? (list.absent ?? []) : [];
  if (
    new Set(absent).size !== absent.length ||
    absent.some((key) => keys.has(key)) ||
    (bucket && !encrypted) ||
    list.count !== list.entries.length ||
    list.bytes !== list.entries.reduce((sum, e) => sum + e.bytes, 0) ||
    keys.size !== list.count ||
    new Set(list.entries.map((e) => e.copy)).size !== list.count ||
    list.entries.some((e) => bucket !== !!e.versionId || e.versionId === 'null')
  )
    throw new InvalidList();
  return list;
}

/** Separate domains for the list and its objects. Never try plaintext after failed authentication. */
export class Codec {
  private readonly secret?: Buffer;
  readonly overhead: number;
  constructor(key: Buffer) {
    if (key.length) this.secret = Buffer.from(hkdfSync('sha256', key, '', 'wp/files/v1', 32));
    this.overhead = this.secret ? 28 : 0;
  }

  private seal(data: Buffer, name: string) {
    if (!this.secret) return data;
    const nonce = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.secret, nonce);
    cipher.setAAD(Buffer.from(name));
    return Buffer.concat([nonce, cipher.update(data), cipher.final(), cipher.getAuthTag()]);
  }
  private open(data: Buffer, name: string) {
    if (!this.secret) return data;
    const cipher = createDecipheriv('aes-256-gcm', this.secret, data.subarray(0, 12));
    cipher.setAAD(Buffer.from(name));
    cipher.setAuthTag(data.subarray(-16));
    const body = cipher.update(data.subarray(12, -16));
    cipher.final(); // GCM authenticates here, with no trailing plaintext.
    return body;
  }

  encode(list: List) {
    const valid = validate(list, !!this.secret);
    const json = JSON.stringify(valid);
    // Append the checksum without serializing the entire list twice.
    const encoded = this.secret
      ? this.seal(Buffer.from(json), 'list')
      : Buffer.from(`${json.slice(0, -1)},"checksum":"${checksumOf(json)}"}`);
    if (encoded.length > MAX_LIST_BYTES) throw new InvalidList();
    return encoded;
  }
  decode(data: Buffer): List {
    try {
      const json = JSON.parse(this.open(data, 'list').toString('utf8'));
      if (this.secret) return validate(json, true);
      const { checksum, ...value } = json;
      if (checksum !== checksumOf(JSON.stringify(value))) throw new InvalidList();
      return validate(value, false);
    } catch {
      throw new InvalidList();
    }
  }

  pack(key: string, data: Buffer, now: Date) {
    const storedAt = now.toISOString();
    const copy = `files/${storedAt.slice(0, 10).replaceAll('-', '')}/${randomUUID().replaceAll('-', '')}`;
    return { entry: { key, copy, storedAt, ...digest(data) }, body: this.seal(data, copy) };
  }
  unpack(e: Entry, body: Buffer) {
    const data = this.open(body, e.copy);
    if (data.length !== e.bytes || digest(data).sha256 !== e.sha256) throw new Error();
    return data;
  }
}

function same(a: Facts, b: Facts) {
  return a.bytes === b.bytes && a.sha256 === b.sha256;
}

export function verifyJournal(list: List, id: string, journal: Facts): Manifest {
  if (list.kind !== 'manifest' || list.stamp !== id) throw new InvalidList();
  if (!same(list.journal, journal)) throw new JournalMismatch(id);
  return list;
}

export function verify(
  list: List,
  id: string,
  dump: Facts,
  journalId: string,
  journal: Facts,
): Manifest {
  const manifest = verifyJournal(list, journalId, journal);
  if (journalId !== id) throw new InvalidList();
  if (!same(manifest.dump, dump)) throw new DumpMismatch();
  return manifest;
}
