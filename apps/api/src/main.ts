import 'reflect-metadata';
import type { Server } from 'node:http';
import { loadRootEnv } from '@wp/config/paths';
import { seedPlans } from '@wp/db/seed';
import type { Db } from '@wp/db';
import type { Redis } from 'ioredis';
import { createApp } from './bootstrap.js';
import { createLogger } from './common/logger.js';
import { runStart } from './common/startup.js';
import { loadConfig } from './config/env.js';
import { DB, REDIS } from './infra/tokens.js';
import { dropLegacyPreviews } from './modules/guests/import-store.js';

loadRootEnv();
const config = loadConfig();
const logger = createLogger(config.logLevel);
await runStart(logger, async () => {
  const app = await createApp(config, logger);
  // Inserts plans that are missing and never overwrites edited numbers.
  await seedPlans(app.get<Db>(DB));
  const host = process.env.API_HOST || (config.isProduction ? '0.0.0.0' : '127.0.0.1');
  const server = app.getHttpServer() as Server;
  // Longer than the ten minutes Caddy allows for a body, so a slow upload ends there, with an answer.
  server.requestTimeout = 660_000;
  server.headersTimeout = 20_000;
  // Longer than the 30 s Caddy keeps an idle connection, so Caddy is always the one to close it.
  server.keepAliveTimeout = 35_000;
  await app.listen(config.apiPort, host);
  logger.info({ port: config.apiPort, host }, 'API is listening');
  // Left by releases that kept previews in Redis. Not awaited: the start must not depend on it.
  void dropLegacyPreviews(app.get<Redis>(REDIS), logger);
});
