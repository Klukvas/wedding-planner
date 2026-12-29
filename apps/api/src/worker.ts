import 'reflect-metadata';
import { writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NestFactory } from '@nestjs/core';
import { loadRootEnv } from '@wp/config/paths';
import type { Redis } from 'ioredis';
import { createLogger, NestPinoLogger } from './common/logger.js';
import { runStart } from './common/startup.js';
import { loadConfig } from './config/env.js';
import { Queues } from './infra/queues.js';
import { REDIS } from './infra/tokens.js';
import { WorkerModule } from './worker.module.js';

/** The container healthcheck reads the age of this file: the worker serves no port. */
const HEARTBEAT = join(tmpdir(), 'worker.alive');
const HEARTBEAT_MS = 15_000;

loadRootEnv();
const config = loadConfig();
const logger = createLogger(config.logLevel);
await runStart(logger, async () => {
  const app = await NestFactory.createApplicationContext(
    WorkerModule.forRoot(config, logger, 'worker'),
    { logger: new NestPinoLogger(logger), abortOnError: false },
  );
  app.enableShutdownHooks();
  const queues = app.get(Queues);
  await queues.startWorkers();
  await queues.scheduleCron();

  const redis = app.get<Redis>(REDIS);
  const beat = () =>
    redis
      .ping()
      .then(() => writeFile(HEARTBEAT, ''))
      .catch((error: unknown) => logger.error({ err: error }, 'Heartbeat failed'));
  await beat();
  setInterval(() => void beat(), HEARTBEAT_MS).unref();
  logger.info('Worker is running');
});
