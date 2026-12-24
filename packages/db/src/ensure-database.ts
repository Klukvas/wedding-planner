import { loadRootEnv } from '@wp/config/paths';
import { databaseUrl } from '@wp/config/runtime';
import { ensureDatabase } from './database.js';

loadRootEnv();
await ensureDatabase(databaseUrl());
