/**
 * `node dist/modules/privacy/reconcile.cli.js`, after restoring a backup: removes exports that
 * the restored database does not know, and lists other objects it does not know. It must see the
 * live database and storage together; with any other pair it would remove exports in use.
 */
import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { loadRootEnv } from '@wp/config/paths';
import type { Db } from '@wp/db';
import { createLogger, NestPinoLogger } from '../../common/logger.js';
import { loadConfig } from '../../config/env.js';
import { reconcileStorage } from '../../infra/stored-files.js';
import { DB } from '../../infra/tokens.js';
import { STORAGE, type StorageProvider } from '../../providers/storage/storage.js';
import { WorkerModule } from '../../worker.module.js';

loadRootEnv();
const config = loadConfig();
const logger = createLogger(config.logLevel);
const app = await NestFactory.createApplicationContext(WorkerModule.forRoot(config, logger), {
  logger: new NestPinoLogger(logger),
  abortOnError: false,
});
try {
  const { removed, failed, unnamed } = await reconcileStorage(
    app.get<Db>(DB),
    app.get<StorageProvider>(STORAGE),
    logger,
  );
  logger.info({ removed, failed }, 'Exports the database does not know');
  if (unnamed.length > 0) {
    logger.warn(
      { count: unnamed.length, keys: unnamed.slice(0, 200) },
      'Other objects the database does not know: left as they are',
    );
  }
  if (failed > 0) process.exitCode = 1;
} finally {
  await app.close();
}
