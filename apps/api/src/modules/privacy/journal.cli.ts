/**
 * For backups and restores. `export` prints the deletion journal, brought up to date from the
 * database when it answers; `import` merges a copy read from stdin into the stored one.
 */
import 'reflect-metadata';
import { text } from 'node:stream/consumers';
import { NestFactory } from '@nestjs/core';
import { loadRootEnv } from '@wp/config/paths';
import { createLogger, NestPinoLogger } from '../../common/logger.js';
import { loadConfig } from '../../config/env.js';
import { WorkerModule } from '../../worker.module.js';
import { DeletionJournal, parseJournal } from './journal.js';

loadRootEnv();
const mode = process.argv[2];
if (mode !== 'export' && mode !== 'import') throw new Error('Usage: journal.cli export|import');

const config = loadConfig();
// Standard output carries the journal itself.
const logger = createLogger('silent');
const app = await NestFactory.createApplicationContext(WorkerModule.forRoot(config, logger), {
  logger: new NestPinoLogger(logger),
  abortOnError: false,
});
try {
  const journal = app.get(DeletionJournal);
  if (mode === 'import') await journal.merge(parseJournal(await text(process.stdin)));
  else {
    await journal.sync().catch((error: Error) => console.error(`Not synced: ${error.name}`));
    const lines = (await journal.read()).map((entry) => JSON.stringify(entry));
    process.stdout.write(lines.map((line) => `${line}\n`).join(''));
  }
} finally {
  await app.close();
}
