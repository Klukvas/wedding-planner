import { existsSync } from 'node:fs';
import { cp, mkdir, rm } from 'node:fs/promises';
import { fromRoot } from '@wp/config/paths';
import { afterEach, describe, expect, it } from 'vitest';
import { proof, release, runner, services } from './script-fixtures.js';

const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

// Docker as the stack sees it. It records each call with its environment and keeps a copy of the
// settings file, which is gone when the script ends.
const docker = `#!/bin/bash
BOX=$(cd "$(dirname "$0")/.." && pwd)
source "$BOX/stack-controls"
echo "$*" >>"$BOX/docker.log"
env | sort >>"$BOX/docker-env"
if [ "$1" = compose ] && [ ! -f "$BOX/settings" ]; then
  cp "$3" "$BOX/settings"
  stat -c %a "$3" 2>/dev/null >"$BOX/settings-mode" || stat -f %Lp "$3" >"$BOX/settings-mode"
fi
case "$*" in
  *' cp caddy:/data/caddy/pki/authorities/local/root.crt '*) echo certificate >"\${!#}" ;;
  *' up -d --wait --no-build '*) if [ -n "$FAIL_UP" ]; then exit 3; fi ;;
  *' ps --all --quiet '*) echo "\${!#}" ;;
  *' ps --all') echo 'wedding-stack-api-1 exited' ;;
  'image inspect --format '*)
    if [[ "$*" == *'{{.Os}}'* ]]; then echo 'id linux/amd64'; else echo id; fi ;;
  'inspect --format '*) if [ "$4" = "$WRONG" ]; then echo bad; else echo id; fi ;;
  *' logs '*) echo 'stack log' ;;
  *' config --format json caddy')
    printf '%s\\n' '{' '  "services": {' '    "caddy": {' '      "sysctls": {' \\
      '        "net.ipv4.tcp_rmem": "4096 65536 262144"' '      }' '    }' '  }' '}' ;;
esac
exit 0
`;

const smoke = `#!/bin/bash
BOX=$(cd "$(dirname "$0")/../.." && pwd)
source "$BOX/stack-controls"
source "$(dirname "$0")/../deploy/lib.sh"
echo "$(env_value WEB_ORIGIN) $(env_value SMOKE_CACERT) $(env_value SMOKE_RESOLVE)" >>"$BOX/smoke"
grep -qx certificate "$(env_value SMOKE_CACERT)"
[ -z "$FAIL_SMOKE" ]
`;

async function fixture() {
  const box = await runner(dirs);
  // record_release needs the system mv: the fake one is for the installer.
  await rm(box.path('bin/mv'));
  for (const dir of ['deploy', 'smoke'])
    await cp(fromRoot('scripts/' + dir), box.path('scripts/' + dir), { recursive: true });
  await box.write('scripts/smoke/smoke.sh', smoke, 0o755);
  await mkdir(box.path('deploy'), { recursive: true });
  for (const file of ['docker-compose.prod.yml', 'docker-compose.test.yml'])
    await box.write(file, 'unused');
  await box.write('bin/docker', docker, 0o755);
  const stack = async (controls = '', env: NodeJS.ProcessEnv = {}) => {
    await box.write('stack-controls', controls);
    for (const file of ['docker.log', 'docker-env', 'settings', 'smoke', 'summary'])
      await rm(box.path(file), { force: true });
    return box.exec('scripts/smoke/stack.sh', {
      GITHUB_SHA: release,
      GITHUB_RUN_ID: '71',
      GITHUB_RUN_ATTEMPT: '3',
      ...env,
    });
  };
  const calls = async () => (await box.read('docker.log')).trim().split('\n');
  return { ...box, stack, calls };
}

describe('the stack test', { timeout: 30_000 }, () => {
  it('starts the exact images through deploy.sh, then writes the proof and tears down', async () => {
    const box = await fixture();
    const result = await box.stack();
    expect(result.ok, result.output).toBe(true);
    expect(JSON.parse(await box.read('release.json'))).toEqual(proof());
    const summary = await box.read('summary');
    expect(summary).toContain('`' + release + '` passed the stack test');
    expect(summary).toContain('Run workflow from main, release=`' + release + '`');

    const calls = await box.calls();
    const at = (pattern: RegExp) => calls.findIndex((call) => pattern.test(call));
    expect(at(/ down --volumes --remove-orphans/)).toBe(0);
    expect(calls.at(-1)).toMatch(/ down --volumes --remove-orphans/);
    expect(at(/ up -d --wait --no-deps caddy$/)).toBeLessThan(at(/ cp caddy:/));
    expect(at(/ cp caddy:/)).toBeLessThan(at(/^pull --quiet /));
    expect(at(/ up -d --wait --no-build --pull never --remove-orphans$/)).toBeGreaterThan(
      at(/ pull --quiet postgres redis caddy mailpit$/),
    );
    // deploy.sh tries Caddy's network setting on the release image before it starts anything.
    const probe = at(
      new RegExp(
        '^run --rm --pull never --network bridge --sysctl net\\.ipv4\\.tcp_rmem=4096 65536 262144 ' +
          '--entrypoint true ghcr\\.io/klukvas/wedding-planner-migrate:' +
          release +
          '$',
      ),
    );
    expect(probe).toBeGreaterThan(at(/^tag .*-migrate@/));
    expect(probe).toBeLessThan(at(/ up -d --wait --no-build /));
    for (const service of services) {
      const image = 'ghcr.io/klukvas/wedding-planner-' + service;
      const ref = image + '@' + proof().images[service];
      expect(calls).toContain('pull --quiet ' + ref);
      expect(calls).toContain('tag ' + ref + ' ' + image + ':' + release);
      expect(calls).toContain(`inspect --format {{.Image}} ${service}`);
    }
    for (const call of calls.filter((line) => line.startsWith('compose ')))
      expect(call).toMatch(/docker-compose\.prod\.yml -f \S*docker-compose\.test\.yml /);
    expect((await box.read('smoke')).trim()).toMatch(
      /^https:\/\/app\.localhost:18443 \S+\/root\.crt app\.localhost:18443:127\.0\.0\.1$/,
    );
    // Its settings lived in a temporary directory, which is gone.
    const work = (await box.read('smoke')).split(' ')[1]!.replace(/\/root\.crt$/, '');
    expect(existsSync(work)).toBe(false);
  });

  it('writes throwaway settings that reach no real provider, whatever the caller has', async () => {
    const box = await fixture();
    const caller = {
      SENTRY_DSN: 'https://key@sentry.example/1',
      METRILARK_PROJECT_KEY: 'mlk_live_pk_caller',
      PAYMENTS_DRIVER: 'creem',
      CREEM_API_KEY: 'creem_caller',
      MAIL_DRIVER: 'resend',
      RESEND_API_KEY: 're_caller',
      STORAGE_DRIVER: 's3',
      LLM_DRIVER: 'http',
      IMAGE_DRIVER: 'fal',
      FAL_KEY: 'fal_caller',
      SITE_ADDRESS: 'caller.example',
      WEB_ORIGIN: 'https://caller.example',
      COMPOSE_PROJECT_NAME: 'wedding-prod',
      COMPOSE_FILE: 'caller.yml',
      DEPLOY_TARGET: 'production',
      RELEASE_DIR: '/caller',
      IMAGE_TAG: 'caller',
      POSTGRES_PASSWORD: 'caller',
      // The receiver's marker on a server: deploy.sh must not write to it here.
      RELEASE_MARKER: box.path('caller-marker'),
    };
    const first = await box.stack('', caller);
    expect(first.ok, first.output).toBe(true);
    const settings = await box.read('settings');
    expect((await box.read('settings-mode')).trim()).toBe('600');
    for (const line of [
      'COMPOSE_EXTRA_FILE=docker-compose.test.yml',
      'COMPOSE_PROJECT_NAME=wedding-stack',
      'SITE_ADDRESS=app.localhost',
      'ALLOW_FAKE_PROVIDERS=true',
      'PAYMENTS_DRIVER=fake',
      'MAIL_DRIVER=smtp',
      'SMTP_URL=smtp://mailpit:1025',
      'STORAGE_DRIVER=fs',
      'LLM_DRIVER=fake',
      'IMAGE_DRIVER=fake',
      'SENTRY_DSN=',
      'METRILARK_PROJECT_KEY=',
      'CADDY_TLS="tls internal"',
      'CADDY_ISSUER=internal',
      'HTTP_PORT=18080',
      'HTTPS_PORT=18443',
    ])
      expect(settings.split('\n')).toContain(line);
    expect(settings).not.toMatch(/^DEPLOY_TARGET=/m);
    for (const name of [
      'POSTGRES_PASSWORD',
      'APP_SECRET',
      'INTERNAL_API_SECRET',
      'FAKE_PAYMENTS_SECRET',
    ])
      expect(settings).toMatch(new RegExp(`^${name}=[0-9a-f]{64}$`, 'm'));
    const environment = await box.read('docker-env');
    for (const [name, value] of Object.entries(caller)) {
      expect(settings.split('\n'), name).not.toContain(name + '=' + value);
      expect(environment.split('\n'), name).not.toContain(name + '=' + value);
    }
    expect(settings + environment).not.toMatch(/caller|creem_|re_caller|fal_|mlk_live/);
    expect(existsSync(box.path('caller-marker'))).toBe(false);
    // The stand's Caddyfile asks for the mailbox password, which Compose requires.
    const password = settings.match(/^GATE_PASSWORD=([0-9a-f]{12})$/m)![1]!;
    expect(settings.split('\n')).toContain('GATE_USER=test');
    expect(settings.split('\n')).toContain(
      'GATE_BASIC=' + Buffer.from('test:' + password).toString('base64'),
    );
    const second = await box.stack();
    expect(second.ok, second.output).toBe(true);
    const secret = (text: string) => text.match(/^APP_SECRET=(.*)$/m)![1];
    expect(secret(await box.read('settings'))).not.toBe(secret(settings));
  });

  it('takes a local registry and other ports for a rehearsal', async () => {
    const box = await fixture();
    const result = await box.stack('', {
      IMAGE_PREFIX: 'localhost:5000/klukvas/wedding-planner',
      HTTP_PORT: '28080',
      HTTPS_PORT: '28443',
    });
    expect(result.ok, result.output).toBe(true);
    const calls = await box.calls();
    expect(calls).toContain(
      'pull --quiet localhost:5000/klukvas/wedding-planner-api@' + proof().images.api,
    );
    expect(calls.join('\n')).not.toContain('ghcr.io');
    expect(await box.read('settings')).toContain('WEB_ORIGIN=https://app.localhost:28443\n');
    for (const env of [{ IMAGE_PREFIX: 'evil host/x' }, { HTTPS_PORT: '443 -p 1' }])
      expect((await box.stack('', env)).ok).toBe(false);
  });

  it.each([
    ['migrations or start', 'FAIL_UP=1'],
    ['smoke', 'FAIL_SMOKE=1'],
    ['a container on other images', 'WRONG=migrate'],
  ])(
    'fails without a proof when %s fails, prints the state and still tears down',
    async (_, controls) => {
      const box = await fixture();
      await box.write('release.json', 'left over');
      const result = await box.stack(controls);
      expect(result.ok).toBe(false);
      expect(existsSync(box.path('release.json'))).toBe(false);
      expect(result.output).toContain('The stack test of ' + release + ' failed');
      expect(result.output).toContain('wedding-stack-api-1 exited');
      expect(result.output).toContain('stack log');
      expect((await box.calls()).at(-1)).toMatch(/ down --volumes --remove-orphans/);
      expect(existsSync(box.path('summary'))).toBe(false);
    },
  );

  it.each([
    ['another commit', { GITHUB_SHA: 'b'.repeat(40) }],
    ['another run', { GITHUB_RUN_ID: '72' }],
    ['another repository', { GITHUB_REPOSITORY_ID: '18' }],
    ['no manifest', { MANIFEST: '' }],
  ])('refuses the manifest of %s before Docker', async (_, env) => {
    const box = await fixture();
    const result = await box.stack('', env);
    expect(result.ok).toBe(false);
    expect(result.output).toContain('invalid release manifest');
    expect(existsSync(box.path('docker.log'))).toBe(false);
    expect(existsSync(box.path('release.json'))).toBe(false);
  });
});
