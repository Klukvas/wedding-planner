// Writes deterministic demo data into the database of this checkout and a CSV for import tests.
import { mkdir, writeFile } from 'node:fs/promises';
import { loadRootEnv, fromRoot } from '@wp/config/paths';
import { databaseUrl } from '@wp/config/runtime';
import { createDb } from '@wp/db';
import { seedPlans } from '@wp/db/seed';
import { loadConfig } from '../apps/api/src/config/env.js';
import { guestsCsv } from './synthetic/csv.js';
import { buildHouseholds } from './synthetic/guests.js';
import { createRandom } from './synthetic/random.js';
import { DEMO_PASSWORD, DEMO_USERS, writeSynthetic } from './synthetic/write.js';

loadRootEnv();
if (process.env.NODE_ENV === 'production') {
  throw new Error('Synthetic data must never be written to production');
}

const config = loadConfig();
const db = createDb({ url: databaseUrl() });
try {
  await seedPlans(db);
  await writeSynthetic(db, config.inviteKeyring);
} finally {
  await db.$disconnect();
}

// A separate list, so that importing it into a new wedding does not duplicate anyone.
const directory = fromRoot('var/synthetic');
await mkdir(directory, { recursive: true });
const csv = guestsCsv(buildHouseholds(createRandom(42), 'csv', 150));
await writeFile(`${directory}/guests-150.csv`, csv);

console.log(`Synthetic data is ready. CSV: ${directory}/guests-150.csv`);
for (const user of Object.values(DEMO_USERS)) console.log(`  ${user.email}`);
console.log(`Password for all demo accounts: ${DEMO_PASSWORD}`);
