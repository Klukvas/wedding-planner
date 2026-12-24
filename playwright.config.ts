import { defineConfig } from '@playwright/test';

// Run through `pnpm e2e` (scripts/e2e.mjs): it builds, starts the stack and sets E2E_*.
export default defineConfig({
  testDir: './e2e',
  testMatch: '**/*.spec.ts',
  outputDir: 'test-results',
  fullyParallel: false,
  workers: 2,
  // A retry would hide a flaky path.
  retries: 0,
  forbidOnly: !!process.env.CI,
  // Generous for a loaded machine; nothing waits a fixed time.
  timeout: 240_000,
  expect: { timeout: 20_000 },
  reporter: [['list']],
  use: {
    baseURL: process.env.E2E_BASE_URL ?? 'http://localhost:3030',
    locale: 'uk-UA',
    timezoneId: 'Europe/Kyiv',
    actionTimeout: 20_000,
    navigationTimeout: 45_000,
    trace: 'off',
  },
});
