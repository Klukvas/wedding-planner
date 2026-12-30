import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { gzip } from 'node:zlib';
import { LIMITS } from '@wp/config/limits';
import { AppError } from '@wp/core/errors';
import { describe, expect, it } from 'vitest';
import { readUpload } from '../../src/modules/guests/import-files.js';
import { pack, PREVIEW_LIMITS, unpack } from '../../src/modules/guests/import-store.js';

const KiB = 1024;
const MiB = 1024 * KiB;

// Loaded by a computed path: the scripts are outside this project's compile root.
const load = <T>(name: string) =>
  import(/* @vite-ignore */ `../../../../scripts/synthetic/${name}.ts`) as Promise<T>;

/** The list of the seed script, with the usual columns, `guests` people long. */
async function syntheticCsv(guests: number, seed: number): Promise<Buffer> {
  const { guestsCsv } = await load<{ guestsCsv(households: unknown): string }>('csv');
  const { buildHouseholds } = await load<{
    buildHouseholds(random: unknown, prefix: string, total: number): unknown;
  }>('guests');
  const { createRandom } = await load<{ createRandom(seed: number): unknown }>('random');
  return Buffer.from(guestsCsv(buildHouseholds(createRandom(seed), 'list', guests)));
}

async function refusal(work: Promise<unknown>): Promise<AppError> {
  const error = await work.then(
    () => null,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(AppError);
  return error as AppError;
}

describe('a stored preview', () => {
  it('comes back as it went in', async () => {
    const value = { source: 'text', encoding: null, text: 'Уляна Шпак, Хома Шпак +1' };
    expect(await unpack(await pack(value))).toEqual(value);
  });

  it('keeps an ordinary list of 150 guests under 64 KiB', async () => {
    const table = await readUpload(await syntheticCsv(150, 42));
    expect(table.rows).toHaveLength(151);
    expect((await pack(table)).length).toBeLessThan(64 * KiB);
  });

  it('keeps the longest list the row limit allows', async () => {
    const table = await readUpload(await syntheticCsv(LIMITS.importMaxRows, 7));
    expect(table.rows).toHaveLength(LIMITS.importMaxRows + 1);
    const packed = await pack(table);
    expect(packed.length).toBeLessThan(PREVIEW_LIMITS.packedBytes / 2);
    expect(await unpack(packed)).toEqual(table);
  });

  it('refuses more than 16 MiB of JSON before packing it', async () => {
    const error = await refusal(pack({ text: 'a'.repeat(16 * MiB) }));
    expect([error.code, error.details]).toEqual([
      'payload_too_large',
      { maxRows: LIMITS.importMaxRows },
    ]);
    // Just under the bound: compressible content passes.
    expect((await pack({ text: 'a'.repeat(16 * MiB - 20) })).length).toBeLessThan(MiB);
  });

  it('refuses content that does not pack under 1 MiB', async () => {
    // Near-random cells, as only a hostile file would have them.
    const rows = Array.from({ length: 400 }, () => [randomBytes(3 * KiB).toString('base64')]);
    const error = await refusal(pack({ source: 'csv', encoding: null, rows }));
    expect(error.code).toBe('payload_too_large');
  });

  it('stops unpacking a bomb at 16 MiB', async () => {
    const bomb = await promisify(gzip)(Buffer.alloc(64 * MiB, 0x20));
    expect(bomb.length).toBeLessThan(PREVIEW_LIMITS.packedBytes);
    const error = await refusal(unpack(bomb));
    expect(error.code).toBe('payload_too_large');
  });

  it('fails cleanly on bytes that are not a packed preview', async () => {
    for (let round = 0; round < 20; round += 1) {
      const bytes = randomBytes(1 + Math.floor(Math.random() * 4 * KiB));
      // Some start like gzip, so that the reader gets past the header.
      const junk =
        round % 2 === 0 ? Buffer.concat([Buffer.from([0x1f, 0x8b, 0x08, 0x00]), bytes]) : bytes;
      await expect(unpack(junk)).rejects.toThrow();
    }
  });

  it('never blocks the event loop with the synchronous zlib calls', async () => {
    const source = await readFile(
      new URL('../../src/modules/guests/import-store.ts', import.meta.url),
      'utf8',
    );
    expect(source).not.toMatch(/(gzip|gunzip|inflate|deflate)Sync/);
  });
});
