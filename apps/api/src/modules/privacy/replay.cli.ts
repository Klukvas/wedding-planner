/** `node dist/modules/privacy/replay.cli.js`, after restoring a backup and before going live. */
import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { loadRootEnv } from '@wp/config/paths';
import { createLogger, NestPinoLogger } from '../../common/logger.js';
import { loadConfig } from '../../config/env.js';
import { WorkerModule } from '../../worker.module.js';
import { Replay } from './replay.js';

loadRootEnv();
const config = loadConfig();
const logger = createLogger(config.logLevel);
const app = await NestFactory.createApplicationContext(WorkerModule.forRoot(config, logger), {
  logger: new NestPinoLogger(logger),
  abortOnError: false,
});
try {
  logger.info(await app.get(Replay).run(), 'Deletion journal replayed');
} finally {
  await app.close();
}
