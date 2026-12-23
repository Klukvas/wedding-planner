import { randomBytes } from 'node:crypto';
import { join } from 'node:path';

export const BASE_URL = process.env.E2E_BASE_URL ?? 'http://localhost:3030';
export const STATE_DIR = process.env.E2E_STATE_DIR ?? join(process.cwd(), 'var', 'e2e');
export const PASSWORD = 'correct-horse-battery';

/** Unique per call, so repeated and parallel runs never meet each other's data. */
export const email = (who: string) => `${who}-${randomBytes(5).toString('hex')}@example.test`;

/** Today plus `days` in the wedding's time zone, as YYYY-MM-DD. */
export const kyivDate = (days: number) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Kyiv' }).format(
    Date.now() + days * 86_400_000,
  );
