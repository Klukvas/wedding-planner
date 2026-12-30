/** Read without syncing before a live stop. S3 exports use the same strict reads during sync too. */
import 'reflect-metadata';
import { lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { AppError } from '@wp/core/errors';
import { createDb } from '@wp/db';
import { loadConfig } from '../../config/env.js';
import { DeletionJournal, JOURNAL_KEY } from '../privacy/journal.js';
import { MAX_JOURNAL_BYTES } from './format.js';
import { liveEntries } from './journal.js';
import { storage } from './source.js';

const config = loadConfig().storage;
const source = storage(config);

async function readLive() {
  let size: number | undefined;
  if (config.driver === 'fs') {
    try {
      if (!(await lstat(join(config.dir, 'journal'))).isDirectory()) throw new Error();
      const file = await lstat(join(config.dir, JOURNAL_KEY));
      if (!file.isFile() || file.size > MAX_JOURNAL_BYTES) throw new Error();
      size = file.size;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    }
  }
  let data: Buffer;
  try {
    data = await source.get(JOURNAL_KEY);
  } catch (error) {
    if (size === undefined && error instanceof AppError && error.code === 'not_found') return [];
    throw error;
  }
  if (
    (size !== undefined && data.length !== size) ||
    (process.argv[2] === 'check' && data.length > MAX_JOURNAL_BYTES)
  )
    throw new Error();
  return liveEntries(data);
}

class BackupJournal extends DeletionJournal {
  override read() {
    return readLive();
  }
}

if (process.argv[2] === 'check') {
  await readLive();
} else if (process.argv[2] === 'export' && config.driver === 's3') {
  const db = createDb({ url: process.env.DATABASE_URL! });
  try {
    const journal = new BackupJournal(db, source);
    await journal.sync().catch(() => console.error('Not synced'));
    for (const entry of await journal.read()) console.log(JSON.stringify(entry));
  } finally {
    await db.$disconnect();
  }
} else throw new Error();
