/**
 * For backups and restores. `export` prints the deletion journal, brought up to date from the
 * database when it answers; `import` merges a copy read from stdin into the stored one.
 * The backup and restore scripts read the export's output: standard output holds only journal
 * lines, a database or store that fails adds the single line "Not synced: <error name>" to
 * standard error, and a journal that cannot be read ends the command with an error.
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
    // What is printed was stored first, unless the failure below says otherwise.
    const { entries, failure } = await journal.export();
    if (failure) console.error(`Not synced: ${failure}`);
    process.stdout.write(entries.map((entry) => `${JSON.stringify(entry)}\n`).join(''));
  }
} finally {
  await app.close();
}
