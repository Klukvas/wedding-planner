import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

// NestJS resolves constructor dependencies from decorator metadata, which SWC emits.
const nest = () =>
  swc.vite({
    jsc: {
      parser: { syntax: 'typescript', decorators: true },
      transform: { legacyDecorator: true, decoratorMetadata: true },
      target: 'es2023',
    },
    module: { type: 'es6' },
  });

export default defineConfig({
  test: {
    projects: [
      { test: { name: 'config', include: ['config/test/**/*.test.ts'] } },
      { test: { name: 'core', include: ['packages/core/test/**/*.test.ts'] } },
      { test: { name: 'web', include: ['apps/web/test/**/*.test.ts'] } },
      {
        plugins: [nest()],
        test: { name: 'api-unit', include: ['apps/api/test/unit/**/*.test.ts'] },
      },
      {
        plugins: [nest()],
        test: {
          name: 'api',
          include: ['apps/api/test/integration/**/*.test.ts'],
          globalSetup: ['apps/api/test/integration/global-setup.ts'],
          // One database and one Redis are shared by all files.
          fileParallelism: false,
          testTimeout: 30_000,
          hookTimeout: 60_000,
        },
      },
    ],
  },
});
