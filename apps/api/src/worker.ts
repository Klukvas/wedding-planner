import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { loadRootEnv } from '@wp/config/paths';
import { createLogger, NestPinoLogger } from './common/logger.js';
import { loadConfig } from './config/env.js';
import { Queues } from './infra/queues.js';
import { WorkerModule } from './worker.module.js';

loadRootEnv();
const config = loadConfig();
const logger = createLogger(config.logLevel);
const app = await NestFactory.createApplicationContext(WorkerModule.forRoot(config, logger), {
  logger: new NestPinoLogger(logger),
  abortOnError: false,
});
app.enableShutdownHooks();
const queues = app.get(Queues);
await queues.startWorkers();
await queues.scheduleCron();
logger.info('Worker is running');
