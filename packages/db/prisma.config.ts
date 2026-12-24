import { databaseUrl } from '@wp/config/runtime';
import { loadRootEnv } from '@wp/config/paths';
import { defineConfig } from 'prisma/config';

loadRootEnv();

export default defineConfig({
  schema: 'prisma/schema',
  migrations: { path: 'prisma/migrations' },
  datasource: { url: databaseUrl() },
});
