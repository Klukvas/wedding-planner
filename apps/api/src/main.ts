import 'reflect-metadata';
import { loadRootEnv } from '@wp/config/paths';
import { seedPlans } from '@wp/db/seed';
import type { Db } from '@wp/db';
import { createApp } from './bootstrap.js';
import { createLogger } from './common/logger.js';
import { loadConfig } from './config/env.js';
import { DB } from './infra/tokens.js';

loadRootEnv();
const config = loadConfig();
const logger = createLogger(config.logLevel);
const app = await createApp(config, logger);
// Inserts plans that are missing and never overwrites edited numbers.
await seedPlans(app.get<Db>(DB));
const host = process.env.API_HOST || (config.isProduction ? '0.0.0.0' : '127.0.0.1');
await app.listen(config.apiPort, host);
logger.info({ port: config.apiPort, host }, 'API is listening');
