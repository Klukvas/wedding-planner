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
    const remote = read('scripts/deploy/remote.sh');
    // One archive, built from the list below: nothing else can join it unnoticed.
    expect(remote.match(/^\s*git archive /gm)).toHaveLength(1);
    expect(remote).toContain('git archive "$tag" "${files[@]}" >"$work/archive"');
    const lists = [...remote.matchAll(/\bfiles\+?=\(([^)]*)\)/g)];
    expect(lists).toHaveLength(2);
    const paths = lists.flatMap(([, list]) => list!.trim().split(/\s+/));
    expect(paths).toContain('scripts/deploy/deploy.sh');
    expect(paths).toContain('scripts/deploy/creem-setup.sh');
    // The receiver refuses any file outside its own list, so both lists must agree.
    const allowed = read('scripts/deploy/receive.sh').match(/\[\[ \$path =~ (\^\S+\$) \]\]/)?.[1];
    expect(allowed).toContain('creem-setup');
    for (const path of paths) {
      expect(path).toMatch(
        /^(deploy\/Caddyfile(\.test)?|docker-compose\.(prod|test)\.yml|scripts\/(deploy\/(creem-setup|deploy|lib|manifest|production|production-check|production-env|production-setup|rollback|setup-lib|test-stand)|smoke\/smoke|backup\/(backup|restore))\.sh)$/,
      );
      expect(path).toMatch(new RegExp(allowed!));
    }
  });

  it('adds creem-setup.sh only when the release commit has it', () => {
    // remote.sh comes from main and git archive refuses a path an older release lacks.
    expect(read('scripts/deploy/remote.sh')).toMatch(
      /if git cat-file -e "\$tag:scripts\/deploy\/creem-setup\.sh" 2>\/dev\/null; then\n\s+files\+=\(scripts\/deploy\/creem-setup\.sh\)\n\s+fi/,
    );
  });
});
