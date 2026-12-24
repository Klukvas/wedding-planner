import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (name: string) => readFileSync(new URL(`../../../${name}`, import.meta.url), 'utf8');

describe('the production web image', () => {
  const compose = read('docker-compose.prod.yml');
  const web = compose.slice(compose.indexOf('\n  web:'), compose.indexOf('\n  caddy:'));

  it('gets the error reporting address when it runs', () => {
    expect(web).toContain('SENTRY_DSN: ${SENTRY_DSN:-}');
  });

  // Without it at build time no reporting code is put into the browser bundle.
  it('gets it when it is built too, and can do without', () => {
    expect(compose).toMatch(/x-build: &build[\s\S]*?args:[\s\S]*?SENTRY_DSN: \$\{SENTRY_DSN:-\}/);
    const dockerfile = read('Dockerfile');
    expect(dockerfile.indexOf('ARG SENTRY_DSN=\n')).toBeGreaterThan(0);
    expect(dockerfile.indexOf('ARG SENTRY_DSN=\n')).toBeLessThan(
      dockerfile.indexOf('pnpm -r run build'),
    );
  });
});
