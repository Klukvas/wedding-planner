import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (name: string) => readFileSync(new URL(`../../../${name}`, import.meta.url), 'utf8');

describe('the production web image', () => {
  const compose = read('docker-compose.prod.yml');
  const web = compose.slice(compose.indexOf('\n  web:'), compose.indexOf('\n  caddy:'));

  it('gets the error reporting address when it runs', () => {
    expect(web).toContain('SENTRY_DSN: ${SENTRY_DSN:-}');
  });

  it('gets the counter key only when it runs, never at build or in the API and worker', () => {
    expect(web).toContain('METRILARK_PROJECT_KEY: ${METRILARK_PROJECT_KEY:-}');
    expect(compose.match(/METRILARK_PROJECT_KEY/g)).toHaveLength(2);
    expect(compose.replace(web, '')).not.toContain('METRILARK');
    expect(read('Dockerfile')).not.toContain('METRILARK');
  });

  // The browser switch is read when the server runs, so a build-time DSN would mean nothing.
  it('is built without it', () => {
    const build = compose.slice(compose.indexOf('x-build: &build'), compose.indexOf('\nservices:'));
    expect(build).not.toContain('args:');
    expect(build).not.toContain('SENTRY_DSN');
    expect(read('Dockerfile')).not.toContain('SENTRY_DSN');
    expect(read('apps/web/next.config.ts')).not.toContain('SENTRY_DSN');
  });

  it('lets the API and the worker read it from the settings file', () => {
    expect(compose).toMatch(/x-server: &server[\s\S]*?env_file: \$\{ENV_FILE:-\.env\.production\}/);
    expect(compose).not.toMatch(/x-server: &server[\s\S]*?SENTRY_DSN[\s\S]*?x-build/);
  });

  it('has no build-time reporting flag left anywhere', () => {
    const files = ['Dockerfile', 'docker-compose.prod.yml', 'apps/web/next.config.ts'];
    const walk = (dir: string): string[] =>
      readdirSync(new URL(`../../../${dir}`, import.meta.url), { withFileTypes: true }).flatMap(
        (entry) => (entry.isDirectory() ? walk(`${dir}/${entry.name}`) : [`${dir}/${entry.name}`]),
      );
    for (const file of [...files, ...walk('apps/web/src')]) {
      expect(read(file), file).not.toContain('WEB_ERROR_REPORTING');
    }
  });
});

describe('deployment settings', () => {
  it('sets the API and worker target explicitly and leaves payment keys optional', () => {
    const compose = read('docker-compose.prod.yml');
    const stand = read('docker-compose.test.yml');
    expect(compose).toMatch(
      /x-server: &server[\s\S]*?environment: &server-environment\s+NODE_ENV: production\s+DEPLOY_TARGET: production/,
    );
    for (const service of ['api', 'worker']) {
      expect(compose).toContain(`  ${service}:\n    <<: *server`);
      expect(stand).toContain(`  ${service}:\n    environment:\n      DEPLOY_TARGET: test`);
    }
    expect(compose).not.toMatch(/\$\{(?:CREEM_|FAKE_|ALLOW_FAKE_)[A-Z_]+:\?/);
    expect(read('scripts/e2e.mjs')).toContain("DEPLOY_TARGET: 'test'");
  });

  it('ships only operational scripts, excluding synthetic and measurement data writers', () => {
    const remote = read('scripts/deploy/remote.sh').replace(/\\\n/g, ' ');
    const archives = [...remote.matchAll(/git archive ([^|\n]+)/g)];
    expect(archives.length).toBeGreaterThan(0);
    for (const [, args] of archives) {
      const members = args!.replace(/\s+\d*[<>]{1,2}\s*(?:"[^"]*"|'[^']*'|\S+)/g, '');
      const paths = members.trim().split(/\s+/).slice(1);
      expect(paths).toContain('scripts/deploy/deploy.sh');
      for (const path of paths) {
        expect(path).toMatch(
          /^(deploy\/Caddyfile(\.test)?|docker-compose\.(prod|test)\.yml|scripts\/(deploy\/(deploy|lib|manifest|production|production-check|production-env|production-setup|rollback|setup-lib|test-stand)|smoke\/smoke|backup\/(backup|restore))\.sh)$/,
        );
      }
    }
  });
});
