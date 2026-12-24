/**
 * `node dist/modules/privacy/replay.cli.js`, after restoring a backup and before going live.
 * Exit code 75: the database is done, the storage did not confirm every removal; run it again.
 * With `check` it only reads a journal from standard input and fails when it is damaged.
 */
import 'reflect-metadata';
import { text } from 'node:stream/consumers';
import { NestFactory } from '@nestjs/core';
import { loadRootEnv } from '@wp/config/paths';
import { createLogger, NestPinoLogger } from '../../common/logger.js';
import { loadConfig } from '../../config/env.js';
import { WorkerModule } from '../../worker.module.js';
import { checkJournal, Replay, StorageUnconfirmed } from './replay.js';

async function replay(): Promise<void> {
  loadRootEnv();
  const config = loadConfig();
  const logger = createLogger(config.logLevel);
  const app = await NestFactory.createApplicationContext(WorkerModule.forRoot(config, logger), {
    logger: new NestPinoLogger(logger),
    abortOnError: false,
  });
  try {
    logger.info(await app.get(Replay).run(), 'Deletion journal replayed');
  } catch (error) {
    if (!(error instanceof StorageUnconfirmed)) throw error;
    logger.error(error.message);
    process.exitCode = 75;
  } finally {
    await app.close();
  }
}

if (process.argv[2] === 'check') {
  console.log(`Journal readable: ${checkJournal(await text(process.stdin))} entries`);
} else {
  await replay();
}
