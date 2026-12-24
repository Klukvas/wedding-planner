import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { repoRoot } from '@wp/config/paths';
import { testDatabaseUrl } from '@wp/config/runtime';
import { createDb } from '@wp/db';
import { ensureDatabase } from '@wp/db/database';
import { seedPlans } from '@wp/db/seed';

export default async function setup(): Promise<void> {
  const url = testDatabaseUrl();
  await ensureDatabase(url);
  execFileSync(join(repoRoot(), 'packages/db/node_modules/.bin/prisma'), ['migrate', 'deploy'], {
    cwd: join(repoRoot(), 'packages/db'),
    env: { ...process.env, DATABASE_URL: url, WP_SKIP_DOTENV: '1' },
    stdio: 'pipe',
  });
  const db = createDb({ url });
  await seedPlans(db, {});
  await db.$disconnect();
}
