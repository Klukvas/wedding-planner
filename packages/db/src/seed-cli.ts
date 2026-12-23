import { loadRootEnv } from '@wp/config/paths';
import { createDb } from './client.js';
import { seedPlans } from './seed.js';

loadRootEnv();
const db = createDb();
try {
  await seedPlans(db);
  console.log('Plans are seeded');
} finally {
  await db.$disconnect();
}
