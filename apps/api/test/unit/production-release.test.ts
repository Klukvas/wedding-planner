import { existsSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { cp, lstat, mkdir, readdir, rm, stat, symlink, utimes } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { fromRoot } from '@wp/config/paths';
import { afterEach, describe, expect, it } from 'vitest';
import {
  fileWorker,
  proof,
  redirect,
  release,
  repository,
  RULES,
  runner,
  services,
} from './script-fixtures.js';

const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

const rmem = '4096 65536 262144';
const setting = 'net.ipv4.tcp_rmem=' + rmem;
const volumes = { caddy: { sysctls: { unrelated: '1' } } };

/** What `docker compose config --format json caddy` prints, laid out as Compose lays it out. */
function composeConfig(
  caddy: Record<string, unknown> = { sysctls: { 'net.ipv4.tcp_rmem': rmem } },
) {
  const services = {
    // Settings of other services are not Caddy's.
    api: { image: 'api', sysctls: { 'net.core.somaxconn': '1024' } },
    caddy: { image: 'caddy:2.10.2-alpine', networks: { default: null }, ...caddy, volumes: [] },
    web: { image: 'web', network_mode: 'none' },
  };
  return JSON.stringify({ name: 'wedding', services, volumes }, null, 2) + '\n';
}

// The calls of the network check. A throwaway container is refused the setting named in REFUSE,
// or refused whatever it asks with NO_START.
const proxyCheck = String.raw`
if [[ $GONE && "$*" == "image inspect $GONE" ]]; then exit 1; fi
# As on such a server: whatever starts Caddy fails, the application alone starts.
if [[ $REFUSE && "$*" == *' up '* && "$*" != *' api worker web' ]]; then exit 1; fi
case "$*" in
  version) [ -z "$NO_DOCKER" ]; exit ;;
  *' config --format json caddy')
    [ -z "$NO_CONFIG" ] && cat "$BOX/config.json" || exit 1
    if [ -f "$BOX/config-tail" ]; then
      sleep 0.1
      cat "$BOX/config-tail" || exit 1
      touch "$BOX/config-complete"
      exit "$CONFIG_STATUS"
    fi
    exit 0 ;;
  *' ps --status running --quiet caddy') if [ -z "$CADDY_DOWN" ]; then echo caddy; fi; exit 0 ;;
  # Whether the running Caddy has INTERNAL_API_SECRET, as caddy-env says: "old" was started before
  # it had one, "gone" cannot be read.
  'inspect --format {{range .Config.Env}}'*' caddy')
    case $(cat "$BOX/caddy-env" 2>/dev/null) in
      old) ;;
      gone) echo 'Error response from daemon: No such container: caddy' >&2; exit 1 ;;
      *) echo yes ;;
    esac
    exit 0 ;;
  'run --rm --pull never --network '*)
    if [ "$NO_START" ]; then echo 'docker: Error response from daemon: no space left on device.' >&2; exit 125; fi
    if [[ $REFUSE && "$*" == *"--sysctl $REFUSE="* ]]; then
      echo 'docker: Error response from daemon: failed to create task for container: runc create failed: open /proc/sys/net/ipv4/tcp_rmem: no such file or directory: unknown.' >&2
      echo "Run 'docker run --help' for more information" >&2
      exit 125
    fi
    exit 0 ;;
esac
`;

const docker = `#!/bin/bash
set -e
BOX=$(dirname "$(dirname "$0")")
source "$BOX/controls"
if [[ $COMPOSE_PROJECT_NAME || $COMPOSE_EXTRA_FILE || $POSTGRES_PASSWORD || $BACKUP_DIR || $DOCKER_HOST ]]; then exit 48; fi
echo "$IMAGE_TAG $*" >>"$BOX/docker.log"
${proxyCheck}
if [[ "$IMAGE_TAG" == "$OLD" && "$*" == *'files.cli.js capabilities'* ]]; then exit 1; fi
# Like the real client: the message names the bucket, the code does not.
refuse() {
  echo "An error occurred ($1) when calling the operation: refused for backup-bucket" >&2
  exit 254
}
case "$*" in
  'pull --quiet '*)
    [[ "$*" == *"-production-"*"@sha256:"* ]] || exit 47
    if [[ "$MISSING" && "$*" == *"-$MISSING@"* ]]; then exit 1; fi ;;
  'tag '*)
    [[ "$2" == *@sha256:* && \${2%@*} = "\${3%:*}" ]]
    echo "$2" >"$BOX/images/\${3##*/}" ;;
  'images '*)
    for tag in "$BOX/images/\${4##*/}:"*; do
      [ -f "$tag" ] || continue
      echo "$4:\${tag##*:}"
    done ;;
  'rmi '*) rm "$BOX/images/\${2##*/}" ;;
  'image inspect '*)
    for image in "$@"; do
      if [[ "$image" == *-production-*:* && "$image" != *@* ]]; then
        [ -f "$BOX/images/\${image##*/}" ] || exit 1
      fi
    done
    if [ "$3" != --format ]; then exit 0; fi
    if [[ "$*" == *'{{.Os}}'* ]]; then echo "id linux/amd64"
    elif [ "$BAD_TAG" ]; then echo bad
    else echo id; fi ;;
  'ps '*com.docker.compose.project=wedding-prod*) if [ "$BUSY" ]; then echo api; fi ;;
  'ps '*) ;;
  'inspect --format '*) if [ "$4" = "$WRONG" ]; then echo bad; else echo id; fi ;;
  *' ps --all --quiet '*) echo "\${!#}" ;;
  *' pull --quiet postgres redis caddy') ;;
  *' up -d --wait '*)
    [ "$IMAGE_PREFIX" = ghcr.io/klukvas/wedding-planner-production ] || exit 46
    [[ "$*" == *"--no-build --pull never"* ]] || exit 42
    echo "$IMAGE_TAG" >"$BOX/running"
    if [[ "$BLOCK_UP" && "$IMAGE_TAG" = "$BLOCK_UP" ]]; then
      touch "$BOX/blocked"
      sleep 20
    fi
    if [[ "$FAIL_UP" && "$IMAGE_TAG" = "$FAIL_UP" ]]; then exit 1; fi ;;
  *' stop caddy web api worker') echo stopped >"$BOX/running" ;;
  *' logs '*)
    if [ -f "$BOX/disconnected" ]; then
      kill -HUP "$PPID"
      kill -PIPE "$PPID"
    fi
    echo 'private log' ;;
  'run --rm --pull never --entrypoint test '*) [ -z "$HELD" ] ;;
  *' psql '*) echo 1 ;;
  *' df -Pk '*) echo Filesystem; echo 'x 1 1 9999999' ;;
  *'replay.cli.js check'*) cat >"$BOX/checked"; exit 1 ;;
  *' pg_dump '*)
    echo "start $IMAGE_TAG" >>"$BOX/order"
    sleep 0.06
    echo dump ;;
  *' pg_restore '*) cat >/dev/null ;;
${fileWorker}
  *'journal.cli.js export'*)
    echo "end $IMAGE_TAG" >>"$BOX/order"
    # 1 for every release, or the tags of the releases that cannot sync.
    if [[ $NOT_SYNCED && ( $NOT_SYNCED = 1 || " $NOT_SYNCED " == *" $IMAGE_TAG "* ) ]]; then
      echo 'Not synced: error' >&2
    fi
    printf '{"by":"%s"}\\n' "$IMAGE_TAG" ;;
  *amazon/aws-cli:*get-object-lock-configuration*)
    case $LOCK in
      fail) exit 254 ;;
      none) refuse ObjectLockConfigurationNotFoundError ;;
      denied) refuse AccessDenied ;;
    esac
    # ENABLED:MODE:DAYS, a compliance lock of 27 days unless the test says otherwise.
    IFS=: read -r enabled mode days <<<"\${LOCK:-Enabled:COMPLIANCE:27}"
    printf '{"ObjectLockConfiguration":{"ObjectLockEnabled":"%s","Rule":{"DefaultRetention":{"Mode":"%s","Days":%s}}}}\\n' \
      "$enabled" "$mode" "$days" ;;
  *amazon/aws-cli:*get-bucket-lifecycle-configuration*)
    case $LIFECYCLE in
      fail) exit 254 ;;
      none) refuse NoSuchLifecycleConfiguration ;;
      denied) refuse AccessDenied ;;
      '') echo '${RULES}' ;;
      *) echo "$LIFECYCLE" ;;
    esac ;;
  *amazon/aws-cli:*list-object-versions*)
    if [ "$LISTED" = fail ]; then exit 254; fi
    for date in $LISTED; do echo "$date"; done ;;
  *amazon/aws-cli:*' s3 ls '*) echo '2000-01-01 00:00:00 5 db-20000101T000000Z.0.dump.enc' ;;
  *amazon/aws-cli:*) ;;
  *) echo "unexpected Docker call: $*" >&2; exit 43 ;;
esac
`;

const smoke = `#!/bin/bash
BOX=$(cd "$(dirname "$0")/../.." && pwd)
source "$BOX/controls"
echo "smoke $IMAGE_TAG" >>"$BOX/order"
echo "$IMAGE_TAG" >>"$BOX/smokes"
[[ "$FAIL_SMOKE" != all && "$IMAGE_TAG" != "$FAIL_SMOKE" ]]
`;

const second = 'b'.repeat(40);
const third = 'c'.repeat(40);
const state = 'var/releases/';
const prefix = 'ghcr.io/klukvas/wedding-planner-production';

async function stand() {
  const box = await runner(dirs);
  for (const dir of ['deploy', 'backup'])
    await cp(fromRoot('scripts/' + dir), box.path('scripts/' + dir), { recursive: true });
  await mkdir(box.path('scripts/smoke'));
  await mkdir(box.path(state), { recursive: true });
  await box.write(
    '.env.production',
    'COMPOSE_PROJECT_NAME=wedding-test\nCOMPOSE_EXTRA_FILE=docker-compose.test.yml\n',
  );
  await box.write('scripts/smoke/smoke.sh', smoke, 0o755);
  await box.write('config.json', composeConfig());
  await box.write('bin/flock', '#!/bin/bash\nexit 0\n', 0o755);
  await rm(box.path('bin/mv'));
  await box.write('docker.log', '');
  await box.write(
    'bin/docker',
    `#!/bin/bash
BOX=$(dirname "$(dirname "$0")")
source "$BOX/controls"
echo "$*" >>"$BOX/docker.log"
${proxyCheck}
case "$*" in
  'ps '*com.docker.compose.project=*) if [ -f "$BOX/running" ]; then echo caddy; fi ;;
  *' cp caddy:'*) [ -f "$BOX/running" ] && echo certificate >"\${!#}" ;;
  *' pg_dump '*) echo dump ;;
  *' pg_restore '*) cat >/dev/null ;;
${fileWorker}
  *'journal.cli.js export'*)
    echo "export by $IMAGE_TAG" >>"$BOX/docker.log"
    [ "$IMAGE_TAG" != "$NOT_SYNCED" ] || echo 'Not synced: Error' >&2 ;;
  *' up '*) echo "$IMAGE_TAG" >"$BOX/running" ;;
  *' stop '*) echo stopped >"$BOX/running" ;;
esac
`,
  );
  const deploy = (env = {}) => box.exec('scripts/deploy/deploy.sh', env, ['r3']);
  return { ...box, deploy };
}

describe('release state on a stand', { timeout: 30_000 }, () => {
  it.each(['deploy', 'rollback'])(
    'holds the settings lock through direct stand %s and reuses fd 8',
    async (script) => {
      const box = await stand();
      await box.write(state + 'current', 'r2\n');
      await box.write(state + 'previous', 'r1\n');
      await box.write('bin/flock', '#!/bin/bash\nexec /usr/bin/flock -n "$@"\n', 0o755);
      await box.write(
        'locked.sh',
        `#!/bin/bash
exec 7<.
/usr/bin/flock 7 || exit 1
if [ "$1" = inherited ]; then exec 8<&7; fi
exec scripts/deploy/${script}.sh r1
`,
      );
      expect((await box.exec('locked.sh', {}, ['competing'])).ok).toBe(false);
      expect(await box.read('docker.log')).toBe('');
      const nested = await box.exec('locked.sh', {}, ['inherited']);
      expect(nested.ok, nested.output).toBe(true);
      expect(await box.read(state + 'current')).toBe('r1\n');
    },
  );

  it('uses the overlay from the file even with the production project name', async () => {
    const box = await stand();
    await box.write(
      '.env.production',
      'COMPOSE_PROJECT_NAME=wedding-prod\nCOMPOSE_EXTRA_FILE=docker-compose.test.yml\n',
    );
    await box.write(state + 'current', 'r2\n');
    const result = await box.deploy({ COMPOSE_EXTRA_FILE: 'other.yml' });
    expect(result.ok, result.output).toBe(true);
    const calls = await box.read('docker.log');
    expect(calls).toContain('docker-compose.test.yml build');
    expect(calls).not.toContain('other.yml');
  });

  it.each(['empty', 'directory', 'dangling', 'invalid', 'previous', 'manifest', 'active'])(
    'refuses a missing or damaged current record before any change (%s)',
    async (damage) => {
      const box = await stand();
      const path = box.path(state + 'current');
      if (damage === 'empty') await box.write(state + 'current', '');
      if (damage === 'invalid') await box.write(state + 'current', 'r2\nr1\n');
      if (damage === 'directory') await mkdir(path);
      if (damage === 'dangling') await symlink('active/current', path);
      if (damage === 'previous') await symlink('active/previous', box.path(state + 'previous'));
      if (damage === 'manifest') await box.write(state + release + '.json', '{}');
      if (damage === 'active') await symlink('.pair-a', box.path(state + 'active'));
      const result = await box.deploy();
      expect(result.ok).toBe(false);
      expect(result.output).toContain('current');
      expect(await box.read('docker.log')).toBe('');
    },
  );

  it('can retry an interrupted first stand deploy with Caddy still running', async () => {
    const box = await stand();
    await box.write('running', 'r3\n');
    const result = await box.deploy();
    expect(result.ok, result.output).toBe(true);
    expect(await box.read(state + 'current')).toBe('r3\n');
    expect(await box.read('docker.log')).not.toContain('pg_dump');
  });

  it('runs the README local start in order, copying the certificate before deploy', async () => {
    const box = await stand();
    await box.write(
      '.env.local-stack',
      'COMPOSE_PROJECT_NAME=wedding-local\nCOMPOSE_EXTRA_FILE=docker-compose.test.yml\n',
    );
    await box.write('bin/git', '#!/bin/bash\necho r3\n', 0o755);
    await box.write(
      'scripts/smoke/smoke.sh',
      '#!/bin/bash\ngrep -qx certificate "$SMOKE_CACERT"\n',
    );
    const result = await box.exec('-ec', {}, [
      `export ENV_FILE="$PWD/.env.local-stack"
docker compose --env-file "$ENV_FILE" -f docker-compose.prod.yml -f docker-compose.test.yml up -d --build --wait
docker compose --env-file "$ENV_FILE" -f docker-compose.prod.yml -f docker-compose.test.yml cp caddy:/data/caddy/pki/authorities/local/root.crt ./var/local-root.crt
SMOKE_CACERT="$PWD/var/local-root.crt" scripts/deploy/deploy.sh`,
    ]);
    expect(result.ok, result.output).toBe(true);
    expect(await box.read(state + 'current')).toBe('r3\n');
    expect(await box.read('docker.log')).toMatch(
      /up -d --build --wait[\s\S]* cp caddy:[\s\S]*docker-compose.test.yml build/,
    );
  });

  it('refuses rollback and backup with a corrupt record even if the image exists', async () => {
    const box = await stand();
    await box.write(state + 'current', 'bad tag\n');
    for (const script of ['deploy/rollback', 'backup/backup']) {
      const result = await box.exec('scripts/' + script + '.sh', {}, ['r1']);
      expect(result.ok).toBe(false);
      expect(result.output).toContain('current');
    }
    expect(await box.read('docker.log')).not.toMatch(/compose |image inspect|run --rm/);
  });

  it('checks the custom release directory before registry login or archive installation', async () => {
    const box = await stand();
    await box.write(
      '.env.production',
      'COMPOSE_PROJECT_NAME=wedding-test\nCOMPOSE_EXTRA_FILE=docker-compose.test.yml\n' +
        'SITE_ADDRESS=site.example\nWEB_ORIGIN=https://site.example\nRELEASE_DIR="custom"\n',
    );
    await mkdir(box.path('custom'));
    await box.write('custom/current', '');
    const receiver = (await box.read('scripts/deploy/receive.sh')).replace(
      '/opt/wedding-planner',
      box.root,
    );
    await box.write('receive', 'source scripts/deploy/lib.sh --release-checks-only\n' + receiver);
    const result = await box.exec('-c', {}, [
      `printf '%s\\n' test deploy ${release} site.example registry owner '' '' token | bash receive`,
    ]);
    expect(result.ok).toBe(false);
    expect(result.output).toContain('check current and its active link in the release directory');
    expect(result.output).not.toContain(box.root);
    expect(await box.read('docker.log')).toBe('');
  });

  it('can retry a failed first start', async () => {
    const box = await stand();
    await box.controls({ FAIL_SMOKE: 'r3' });
    expect((await box.deploy()).ok).toBe(false);
    expect(await box.read('running')).toBe('stopped\n');
    await box.controls({});
    const retry = await box.deploy();
    expect(retry.ok, retry.output).toBe(true);
    expect(await box.read(state + 'current')).toBe('r3\n');
  });

  it('backs up the stand before upgrading its plain files', async () => {
    const box = await stand();
    await box.write(state + 'current', 'r2\n');
    await box.write(state + 'previous', 'r1\n');
    const result = await box.deploy();
    expect(result.ok, result.output).toBe(true);
    expect(await box.read('docker.log')).toMatch(/ pg_dump [\s\S]* up /);
    expect(await box.read(state + 'current')).toBe('r3\n');
    expect(await box.read(state + 'previous')).toBe('r2\n');
  });

  it('builds the newer release and lets it export the journal the running one cannot', async () => {
    const box = await stand();
    await box.write(state + 'current', 'r2\n');
    const result = await box.deploy({ NOT_SYNCED: 'r2' });
    expect(result.ok, result.output).toBe(true);
    expect(result.output).toContain('The release being installed exported the deletion journal');
    expect(await box.read('docker.log')).toMatch(
      / build\n[\s\S]*export by r2\n[\s\S]*export by r3\n/,
    );
    expect(await box.read(state + 'current')).toBe('r3\n');
  });
});

describe('settings without the test overlay', { timeout: 30_000 }, () => {
  it.each([
    '',
    'COMPOSE_PROJECT_NAME=wedding-test',
    'COMPOSE_PROJECT_NAME=custom\nCOMPOSE_EXTRA_FILE=other.yml',
    'COMPOSE_EXTRA_FILE=docker-compose.test.yml\nCOMPOSE_EXTRA_FILE=',
  ])('blocks manual deploy and rollback before Docker (%j)', async (settings) => {
    const box = await stand();
    await box.write('.env.production', settings + '\n');
    await box.write(state + 'current', release + '\n');
    for (const script of ['deploy', 'rollback']) {
      const result = await box.exec(
        'scripts/deploy/' + script + '.sh',
        { COMPOSE_EXTRA_FILE: 'docker-compose.test.yml', DEPLOY_TARGET: 'test' },
        [second],
      );
      expect(result.ok).toBe(false);
      expect(result.output).toContain('production workflow');
    }
    expect(await box.read('docker.log')).toBe('');
  });

  it('locks and refuses backup and restore when the project and backup settings are lost', async () => {
    const box = await stand();
    await box.write('.env.production', 'BACKUP_PING_URL=https://monitor.example/job\n');
    await box.write(state + 'current', release + '\n');
    await box.write('bin/flock', '#!/bin/bash\nif [ "$1" = 8 ]; then echo locked >>locks; fi\n');
    await box.write('bin/curl', '#!/bin/bash\ncat >ping\n', 0o755);
    await box.write('test.dump', 'copy');
    await box.write('journal.jsonl', '{}');
    const inherited = {
      COMPOSE_EXTRA_FILE: 'docker-compose.test.yml',
      COMPOSE_PROJECT_NAME: 'wedding-test',
      BACKUP_PING_URL: 'https://wrong.example/job',
    };
    for (const result of [
      await box.exec('scripts/backup/backup.sh'),
      await box.exec('scripts/backup/backup.sh', inherited),
      await box.exec('scripts/backup/restore.sh', inherited, [
        'test.dump',
        'journal.jsonl',
        '--yes',
      ]),
    ]) {
      expect(result.ok).toBe(false);
      expect(result.output).toContain('COMPOSE_PROJECT_NAME');
    }
    expect(await box.read('locks')).toBe('locked\nlocked\nlocked\n');
    expect(await box.read('ping')).toContain('https://monitor.example/job/fail');
    expect(await box.read('docker.log')).toBe('');
    expect(existsSync(box.path('var/backups'))).toBe(false);
  });
});

async function installed() {
  const box = await runner(dirs);
  const setup = await box.run(box.answers);
  expect(setup.ok, setup.output).toBe(true);
  await mkdir(box.path('images'));
  for (const dir of ['deploy', 'backup'])
    await cp(fromRoot('scripts/' + dir), box.path('scripts/' + dir), { recursive: true });
  await mkdir(box.path('scripts/smoke'));
  await box.write('scripts/smoke/smoke.sh', smoke, 0o755);
  await box.write('bin/docker', docker, 0o755);
  await box.write('config.json', composeConfig());
  await box.write('bin/curl', '#!/bin/bash\ncat >/dev/null\n', 0o755);
  await box.write('docker.log', '');
  const run = async (
    tag: string,
    operation = 'deploy',
    env: NodeJS.ProcessEnv = {},
    disconnected = false,
  ) => {
    await box.controls(env);
    return box.exec(
      'scripts/deploy/production.sh',
      { MANIFEST: JSON.stringify(proof(tag)), ...env },
      [operation, tag, 'site.example', repository, '13'],
      disconnected,
    );
  };
  const pointers = async () =>
    Promise.all(['current', 'previous'].map(async (name) => (await box.read(state + name)).trim()));
  return { ...box, setup: box.run, run, pointers };
}

describe('production releases', { timeout: 30_000 }, () => {
  it('requires a readable current release before pulling, even if a failed read returns a tag', async () => {
    const box = await installed();
    expect((await box.run(release)).ok).toBe(true);
    await box.write('docker.log', '');
    await box.write(
      'bin/cat',
      `#!/bin/bash
if [[ $1 = */current ]]; then /bin/cat "$1"; exit 1; fi
exec /bin/cat "$@"
`,
      0o755,
    );
    const result = await box.run(second);
    expect(result.ok).toBe(false);
    expect(result.output).toContain('current');
    expect(await box.read('docker.log')).toBe('');
    expect(await box.read('running')).toBe(release + '\n');
  });

  it('refuses first deployment over a running production project or an orphaned manifest', async () => {
    const box = await installed();
    const busy = await box.run(second, 'deploy', { BUSY: '1' });
    expect(busy.ok).toBe(false);
    expect(busy.output).toContain('wedding-prod');
    await box.write(state + release + '.json', JSON.stringify(proof()));
    const missing = await box.run(second);
    expect(missing.ok).toBe(false);
    expect(missing.output).toContain('current');
    expect(await box.read('docker.log')).not.toMatch(/pull |tag | up | stop /);
  });

  it('can retry after an interruption publishing the first pair and manifest', async () => {
    const box = await installed();
    await box.write(
      'bin/mv',
      `#!/bin/bash
if [[ \${!#} == */previous ]]; then kill -TERM "$PPID"; exit 1; fi
exec /usr/bin/mv "$@"
`,
    );
    expect((await box.run(release)).ok).toBe(false);
    expect(await box.read('running')).toBe('stopped\n');
    await rm(box.path('bin/mv'));
    const retry = await box.run(second);
    expect(retry.ok, retry.output).toBe(true);
    expect(await box.pointers()).toEqual([second, '']);
    expect(existsSync(box.path(state + release + '.json'))).toBe(false);
    expect(await box.read('order')).toContain(`end ${second}`);
  });

  it('backs up the first confirmed release, preserves previous on retry and swaps it on rollback', async () => {
    const box = await installed();
    const first = await box.run(release);
    expect(first.ok, first.output).toBe(true);
    expect(await box.pointers()).toEqual([release, '']);
    expect(JSON.parse(await box.read(state + release + '.json'))).toEqual(proof());
    expect(await box.read('order')).toBe(`smoke ${release}\nstart ${release}\nend ${release}\n`);
    expect(
      (await readdir(box.path('var/backups'))).some((file) => file.endsWith('.dump.enc')),
    ).toBe(true);
    const calls = await box.read('docker.log');
    expect((await box.run(second, 'rollback')).ok).toBe(false);
    expect(await box.read('docker.log')).toBe(calls);
    for (const tag of [second, second]) {
      const result = await box.run(tag);
      expect(result.ok, result.output).toBe(true);
      expect(await box.pointers()).toEqual([second, release]);
    }
    const before = await box.read('docker.log');
    expect((await box.run(third, 'rollback')).ok).toBe(false);
    expect(await box.read('docker.log')).toBe(before);
    expect((await box.run(release, 'rollback', { MANIFEST: '' })).ok).toBe(true);
    expect(await box.pointers()).toEqual([release, second]);
    const log = await box.read('docker.log');
    expect(log).not.toMatch(/ build | pull --quiet (migrate|api|worker|web)|latest/);
    expect(log.match(/pull --quiet ghcr.*@sha256:/g)).toHaveLength(16);
  });

  it('keeps only current and previous tags in the repositories pulled by digest', async () => {
    const box = await installed();
    const settings = await box.read('.env.production');
    await box.write('.env.production', settings.replace(/^IMAGE_PREFIX=.*\n/m, ''));
    for (const tag of [release, second, third]) {
      const manifest = proof(tag);
      for (const service of services) manifest.images[service] = 'sha256:' + tag[0]!.repeat(64);
      const result = await box.run(tag, 'deploy', { MANIFEST: JSON.stringify(manifest) });
      expect(result.ok, result.output).toBe(true);
    }
    expect(await box.pointers()).toEqual([third, second]);
    const kept = services.flatMap((service) =>
      [second, third].map((tag) => `wedding-planner-production-${service}:${tag}`),
    );
    expect((await readdir(box.path('images'))).sort()).toEqual(kept.sort());
    for (const image of kept) {
      const digest = 'sha256:' + image.at(-1)!.repeat(64);
      expect((await box.read('images/' + image)).trim()).toBe(
        'ghcr.io/klukvas/' + image.split(':')[0] + '@' + digest,
      );
    }
    const calls = await box.read('docker.log');
    for (const service of services) expect(calls).toContain(`rmi ${prefix}-${service}:${release}`);
  });

  it.each([{ FAIL_SMOKE: release }, { FAIL_UP: release }, { WRONG: 'migrate' }])(
    'stops an unconfirmed first release, keeping data and private logs (%j)',
    async (env) => {
      const box = await installed();
      const result = await box.run(release, 'deploy', env);
      expect(result.ok).toBe(false);
      expect(result.output).not.toContain('private log');
      expect(await box.read('running')).toBe('stopped\n');
      expect(await box.read('docker.log')).not.toMatch(/down|volume rm|pg_dump/);
      expect(existsSync(box.path(state + 'current'))).toBe(false);
      const log = state + 'failed-' + release + '.log';
      expect((await stat(box.path(log))).mode & 0o777).toBe(0o600);
      expect(await box.read(log)).toContain('private log');
      expect(existsSync(box.path(state + release + '.json'))).toBe(false);
      const retry = await box.run(release);
      expect(retry.ok, retry.output).toBe(true);
    },
  );

  it.each(['APP_SECRET', 'INVITE_TOKEN_SECRET'])(
    'setup after the first release never replaces a lost %s, even through a broken current link',
    async (name) => {
      const box = await installed();
      expect((await box.run(release)).ok).toBe(true);
      // The installer's own stand-ins and paths, so that only the guard can stop it.
      for (const tool of ['docker', 'curl'])
        await cp(box.path('bin/systemctl'), box.path('bin/' + tool));
      for (const script of ['production-setup', 'setup-lib']) {
        const file = 'scripts/deploy/' + script + '.sh';
        await box.write(file, redirect(await box.read(file), box.root), 0o755);
      }
      const settings = await box.read('.env.production');
      const lost = settings.replace(new RegExp(`^${name}=.*\n`, 'm'), '');
      expect(lost).not.toBe(settings);
      await box.write('.env.production', lost);
      for (const broken of [false, true]) {
        if (broken) await rm(box.path(state + 'active'));
        const result = await box.setup();
        expect(result.ok, result.output).toBe(false);
        expect(result.output).toContain(`restore the missing ${name}`);
        expect(await box.read('.env.production')).toBe(lost);
      }
    },
  );

  it.each(['TERM', 'HUP', 'PIPE'] as const)(
    'runs the previous release again when %s reaches the whole group during up',
    async (signal) => {
      const box = await installed();
      expect((await box.run(release)).ok).toBe(true);
      const interrupt = async (tag: string, operation: string) => {
        await rm(box.path('blocked'), { force: true });
        await box.controls({ BLOCK_UP: tag });
        const proc = spawn(
          'bash',
          ['scripts/deploy/production.sh', operation, tag, 'site.example', repository, '13'],
          {
            cwd: box.root,
            detached: true,
            env: { ...box.env, MANIFEST: JSON.stringify(proof(tag)) },
            stdio: ['ignore', 'pipe', 'pipe'],
          },
        );
        let output = '';
        for (const stream of [proc.stdout, proc.stderr])
          stream.on('data', (data) => (output += data));
        const closed = new Promise<number | null>((resolve) => proc.on('close', resolve));
        for (let tries = 0; !existsSync(box.path('blocked')); tries++) {
          expect(tries, output).toBeLessThan(500);
          await new Promise((wait) => setTimeout(wait, 20));
        }
        process.kill(-proc.pid!, `SIG${signal}`);
        expect(await closed, output).not.toBe(0);
        await box.controls({});
        return output;
      };
      // A second release, then a separate rollback after a good one.
      await interrupt(second, 'deploy');
      expect(await box.read('running')).toBe(release + '\n');
      expect(await box.pointers()).toEqual([release, '']);
      expect((await box.run(second)).ok).toBe(true);
      await interrupt(release, 'rollback');
      expect(await box.read('running')).toBe(second + '\n');
      expect(await box.pointers()).toEqual([second, release]);
      expect(existsSync(box.path(state + 'recovery-failed'))).toBe(false);
    },
  );

  it('keeps bucket, endpoint and server paths out of what a release and its backup print', async () => {
    const box = await installed();
    const outputs = [
      await box.run(release),
      await box.run(second),
      await box.run(third, 'deploy', { FAIL_SMOKE: third }),
    ].map((result) => result.output);
    await box.controls({ LISTED: 'fail' });
    outputs.push((await box.exec('scripts/backup/backup.sh')).output);
    await box.write('var/backups/db-x.dump.partial', 'cut short');
    outputs.push((await box.exec('scripts/backup/backup.sh')).output);
    const all = outputs.join('\n');
    expect(all).toContain('Uploaded the dump and the journal off-site');
    expect(all).toContain('failed-' + third + '.log');
    expect(all).toContain('db-x.dump.partial');
    for (const value of ['backup-bucket', 'backup.example', box.root, 'var/'])
      expect(all.includes(value), value).toBe(false);
  });

  it('never deletes in the bucket and tells the monitoring address about overdue copies', async () => {
    const box = await installed();
    expect((await box.run(release)).ok).toBe(true);
    await box.write('bin/curl', '#!/bin/bash\ncat >>pings\n', 0o755);
    const day = 86_400_000;
    const ago = (days: number) => new Date(Date.now() - days * day).toISOString();
    for (const [listed, late] of [
      ['', false],
      ['None', false],
      [`${ago(1)} ${ago(31)}`, false],
      [`${ago(1)} ${ago(33)}`, true],
      ['unreadable', true],
      ['fail', true],
    ] as const) {
      await box.write('pings', '');
      await box.controls({ LISTED: listed });
      const result = await box.exec('scripts/backup/backup.sh');
      expect(result.ok, result.output).toBe(true);
      expect(result.output.includes('warning: '), listed).toBe(late);
      expect((await box.read('pings')).trim().endsWith('/fail"'), listed).toBe(late);
    }
    expect(await box.read('docker.log')).not.toMatch(/ s3 rm |delete-object|delete-objects/);
  });

  it('warns and tells the monitoring address when the bucket lock does not fit the promise', async () => {
    const box = await installed();
    expect((await box.run(release)).ok).toBe(true);
    await box.write('bin/curl', '#!/bin/bash\ncat >>pings\n', 0o755);
    for (const [lock, weak] of [
      ['Enabled:COMPLIANCE:27', false],
      ['Enabled:COMPLIANCE:28', false],
      ['Enabled:COMPLIANCE:26', true],
      // Longer than setup accepts: copies would outlive the promised 30 days.
      ['Enabled:COMPLIANCE:29', true],
      ['Enabled:COMPLIANCE:30', true],
      ['Enabled:COMPLIANCE:365', true],
      ['Enabled:COMPLIANCE:1', true],
      ['Enabled:GOVERNANCE:27', true],
      ['Enabled:COMPLIANCE:None', true],
      ['None:None:None', true],
      ['unreadable', true],
      ['fail', true],
      ['none', true],
      ['denied', true],
    ] as const) {
      await box.write('pings', '');
      // A lock of 28 days goes with the rule of 28 days the README asked for before.
      const earlier = lock.endsWith(':28')
        ? { LIFECYCLE: RULES.replace('"Days":27', '"Days":28') }
        : {};
      await box.controls({ LOCK: lock, ...earlier });
      const result = await box.exec('scripts/backup/backup.sh');
      expect(result.ok, result.output).toBe(true);
      expect(result.output.includes('warning: '), lock).toBe(weak);
      expect(result.output).not.toMatch(/backup-bucket|backup\.example/);
      expect((await box.read('pings')).trim().endsWith('/fail"'), lock).toBe(weak);
    }
    expect(await box.read('docker.log')).toContain('get-object-lock-configuration');
  });

  const rule = (change: object, others: object[] = []) =>
    JSON.stringify({
      Rules: [
        {
          ID: 'backups',
          Status: 'Enabled',
          Filter: { Prefix: '' },
          Expiration: { Days: 27 },
          NoncurrentVersionExpiration: { NoncurrentDays: 1 },
          ...change,
        },
        ...others,
      ],
    });
  const markers = {
    Status: 'Enabled',
    Filter: {},
    Expiration: { ExpiredObjectDeleteMarker: true },
  };

  it('warns the same night when the lifecycle rule of the bucket is gone or changed', async () => {
    const box = await installed();
    expect((await box.run(release)).ok).toBe(true);
    await box.write('bin/curl', '#!/bin/bash\ncat >>pings\n', 0o755);
    for (const [name, controls, warning] of [
      ['the README rule', {}, null],
      ['no Filter', { LIFECYCLE: rule({ Filter: undefined }) }, null],
      [
        'an old empty top-level Prefix',
        { LIFECYCLE: rule({ Filter: undefined, Prefix: '' }) },
        null,
      ],
      // What the README asked for before.
      ['the earlier rule of 28 days', { LIFECYCLE: rule({ Expiration: { Days: 28 } }) }, null],
      [
        'lock 28',
        { LOCK: 'Enabled:COMPLIANCE:28', LIFECYCLE: rule({ Expiration: { Days: 28 } }) },
        null,
      ],
      [
        'lock 28 with the README rule',
        { LOCK: 'Enabled:COMPLIANCE:28' },
        'rule of the backup bucket changed',
      ],
      ['rule missing', { LIFECYCLE: 'none' }, 'has no lifecycle rule'],
      [
        'rule changed',
        { LIFECYCLE: rule({ Expiration: { Days: 29 } }) },
        'rule of the backup bucket changed',
      ],
      ['a prefix filter', { LIFECYCLE: rule({ Filter: { Prefix: 'db-' } }) }, 'changed'],
      [
        'an old top-level Prefix of db-',
        { LIFECYCLE: rule({ Filter: undefined, Prefix: 'db-' }) },
        'changed',
      ],
      [
        'the markers rule without Days',
        { LIFECYCLE: rule({ Expiration: { ExpiredObjectDeleteMarker: true } }, [markers]) },
        'changed',
      ],
      [
        'NewerNoncurrentVersions',
        {
          LIFECYCLE: rule({
            NoncurrentVersionExpiration: { NoncurrentDays: 1, NewerNoncurrentVersions: 1 },
          }),
        },
        'changed',
      ],
      [
        'expiry shorter than the lock',
        { LIFECYCLE: rule({ Expiration: { Days: 26 } }) },
        'changed',
      ],
      [
        'expiry shorter than lock 28',
        {
          LOCK: 'Enabled:COMPLIANCE:28',
          LIFECYCLE: rule({
            Expiration: { Days: 27 },
            NoncurrentVersionExpiration: { NoncurrentDays: 2 },
          }),
        },
        'changed',
      ],
      ['lock 29', { LOCK: 'Enabled:COMPLIANCE:29' }, 'not locked in compliance mode for 27 or 28'],
      ['a disabled rule', { LIFECYCLE: rule({ Status: 'Disabled' }, [markers]) }, 'changed'],
      ['access denied', { LIFECYCLE: 'denied' }, 'may not read the lifecycle rule'],
      ['an unreadable rule', { LIFECYCLE: 'fail' }, 'could not be read, so it was not checked'],
    ] as const) {
      await box.write('pings', '');
      await box.controls(controls);
      const result = await box.exec('scripts/backup/backup.sh');
      expect(result.ok, result.output).toBe(true);
      const warnings = result.output.split('\n').filter((line) => line.startsWith('warning: '));
      if (warning) expect(warnings.join('\n'), name).toContain(warning);
      else expect(warnings, name).toEqual([]);
      expect(result.output).not.toMatch(/backup-bucket|backup\.example/);
      expect((await box.read('pings')).trim().endsWith('/fail"'), name).toBe(warning !== null);
    }
    expect(await box.read('docker.log')).toContain('get-bucket-lifecycle-configuration');
    expect(await readdir(box.path('var/backups'))).not.toContainEqual(
      expect.stringMatching(/partial$/),
    );
  });

  it('says the rules were not checked when jq is missing, keeping the backup', async () => {
    const box = await installed();
    expect((await box.run(release)).ok).toBe(true);
    await box.write('bin/curl', '#!/bin/bash\ncat >>pings\n', 0o755);
    await box.write('pings', '');
    // Every tool the test runs with, except jq.
    const tools = box.path('tools');
    await mkdir(tools);
    for (const dir of process.env.PATH!.split(':')) {
      // A relative entry would give dangling links. lstat sees a link even where it points nowhere.
      if (!isAbsolute(dir)) continue;
      for (const name of await readdir(dir).catch(() => [])) {
        if (name === 'jq' || (await lstat(join(tools, name)).catch(() => null))) continue;
        await symlink(join(dir, name), join(tools, name));
      }
    }
    const before = (await readdir(box.path('var/backups'))).length;
    const result = await box.exec('scripts/backup/backup.sh', {
      PATH: box.path('bin') + ':' + tools,
    });
    expect(result.ok, result.output).toBe(true);
    expect(result.output).toContain(
      'warning: jq is not installed, so the Object Lock and the lifecycle rule of the backup bucket were not checked',
    );
    expect(result.output).toContain('Uploaded the dump and the journal off-site');
    expect((await readdir(box.path('var/backups'))).length).toBe(before + 3);
    expect((await box.read('pings')).trim().endsWith('/fail"')).toBe(true);
  });

  it('reports the first backup failure separately, leaving the confirmed site live', async () => {
    const box = await installed();
    const result = await box.run(release, 'deploy', { NOT_SYNCED: '1' });
    expect(result.ok).toBe(false);
    expect(result.output).toContain('release is live');
    expect(await box.pointers()).toEqual([release, '']);
    expect(await box.read('running')).toBe(release + '\n');
  });

  // Rolled back to a release that cannot read what the newer one wrote to the journal.
  async function rolledBack() {
    const box = await installed();
    for (const [tag, operation] of [
      [release, 'deploy'],
      [second, 'deploy'],
      [release, 'rollback'],
    ] as const)
      expect((await box.run(tag, operation)).ok).toBe(true);
    await box.write('order', '');
    await box.write('docker.log', '');
    const journals = async () =>
      (await readdir(box.path('var/backups'))).filter((name) => name.startsWith('journal-'));
    return { ...box, journals, before: await journals() };
  }

  it('backs up S3 before an upgrade with the running exporter and installing file tool', async () => {
    const box = await installed();
    expect((await box.run(release)).ok).toBe(true);
    await box.write('docker.log', '');
    const result = await box.run(second, 'deploy', { OLD: release, NOT_SYNCED: second });
    expect(result.ok, result.output).toBe(true);
    const calls = (await box.read('docker.log')).split('\n');
    const steps = calls.filter((call) =>
      /privacy\/journal.cli.js export|files.cli.js (copy|probe|finish)| up -d --wait .*--remove-orphans/.test(
        call,
      ),
    );
    expect(steps.map((line) => line.split(' ')[0])).toEqual([
      second,
      second,
      release,
      second,
      second,
      second,
      second,
    ]);
    expect(steps[0]).toContain('files.cli.js copy');
    expect(steps[1]).toContain('files.cli.js probe --backup');
    expect(steps[2]).toContain('privacy/journal.cli.js export');
    expect(steps[3]).toContain('files.cli.js probe --export --backup');
    expect(steps[4]).toContain('--second');
    expect(steps[5]).toContain('files.cli.js finish');
    expect(steps[6]).toContain(' up -d --wait ');
  });

  it('installs the newer release again when only it can export the journal', async () => {
    const box = await rolledBack();
    const result = await box.run(second, 'deploy', { NOT_SYNCED: release });
    expect(result.ok, result.output).toBe(true);
    expect(result.output).toContain('The release being installed exported the deletion journal');
    expect(await box.read('order')).toBe(
      `start ${release}\nend ${release}\nend ${second}\nsmoke ${second}\n`,
    );
    expect(await box.pointers()).toEqual([second, release]);
    expect(await box.read('running')).toBe(second + '\n');
    const added = (await box.journals()).filter((name) => !box.before.includes(name));
    expect(added).toHaveLength(1);
    expect(await box.read('var/backups/' + added[0])).toBe(`{"by":"${second}"}\n`);
    expect((await readdir(box.path('var/backups'))).some((name) => name.endsWith('.partial'))).toBe(
      false,
    );
  });

  it('stops the deploy and keeps the running release when neither can export the journal', async () => {
    const box = await rolledBack();
    const result = await box.run(second, 'deploy', { NOT_SYNCED: `${release} ${second}` });
    expect(result.ok).toBe(false);
    expect(result.output).toContain('neither the running release nor the one being installed');
    for (const value of ['backup-bucket', 'backup.example', box.root])
      expect(result.output.includes(value), value).toBe(false);
    expect(await box.read('docker.log')).not.toMatch(/ up | stop /);
    expect(await box.read('running')).toBe(release + '\n');
    expect(await box.pointers()).toEqual([release, second]);
    expect(await box.journals()).toEqual(box.before);
    expect((await readdir(box.path('var/backups'))).some((name) => name.endsWith('.partial'))).toBe(
      false,
    );
  });

  it('lets a plain backup fail, not export with a newer release', async () => {
    const box = await rolledBack();
    await box.controls({ NOT_SYNCED: release });
    const result = await box.exec('scripts/backup/backup.sh');
    expect(result.ok).toBe(false);
    expect(result.output).toContain('the deletion journal could not be synced');
    expect((await box.read('docker.log')).match(/journal\.cli\.js export/g)).toHaveLength(1);
    expect(await box.journals()).toEqual(box.before);
  });

  it('refuses missing, changed and incompatible images before switching', async () => {
    const box = await installed();
    for (const env of [{ MISSING: 'worker' }, { BAD_TAG: '1' }]) {
      expect((await box.run(release, 'deploy', env)).ok).toBe(false);
      expect(await box.read('docker.log')).not.toContain(' up ');
    }
    expect((await box.run(release)).ok).toBe(true);
    const changed = proof();
    changed.images.api = 'sha256:' + 'b'.repeat(64);
    expect((await box.run(release, 'deploy', { MANIFEST: JSON.stringify(changed) })).ok).toBe(
      false,
    );
    expect((await box.run(second)).ok).toBe(true);
    const before = await box.read('docker.log');
    for (const env of [{ HELD: '1' }, { MISSING: 'migrate' }]) {
      expect((await box.run(release, 'rollback', env)).ok).toBe(false);
    }
    await rm(box.path(state + release + '.json'));
    expect((await box.run(release, 'rollback')).ok).toBe(false);
    expect((await box.read('docker.log')).slice(before.length)).not.toMatch(/ up |pg_dump/);
    expect(await box.pointers()).toEqual([second, release]);
  });

  it('recovers from a bad deploy and a bad rollback and marks a failed recovery', async () => {
    const box = await installed();
    expect((await box.run(release)).ok).toBe(true);
    expect((await box.run(second, 'deploy', { FAIL_UP: second })).ok).toBe(false);
    expect(await box.pointers()).toEqual([release, '']);
    expect(await box.read('running')).toBe(release + '\n');
    expect((await box.run(second)).ok).toBe(true);
    expect((await box.run(release, 'rollback', { FAIL_SMOKE: release })).ok).toBe(false);
    expect(await box.pointers()).toEqual([second, release]);
    expect(await box.read('running')).toBe(second + '\n');
    expect((await box.read('smokes')).trim().split('\n').slice(-2)).toEqual([release, second]);
    const failure = await box.run(release, 'rollback', { FAIL_SMOKE: 'all' });
    expect(failure.ok).toBe(false);
    expect(failure.output).toContain('ERROR: recovery failed');
    expect(existsSync(box.path(state + 'recovery-failed'))).toBe(true);
  });

  it.each(['BACKUP_KEY_FILE', 'BACKUP_S3_BUCKET', 'both'])(
    'reports /fail before dumping when production loses %s',
    async (missing) => {
      const box = await installed();
      expect((await box.run(release)).ok).toBe(true);
      const settings = await box.read('.env.production');
      const names = missing === 'both' ? 'BACKUP_KEY_FILE|BACKUP_S3_BUCKET' : missing;
      await box.write('.env.production', settings.replace(new RegExp(`^(${names})=.*$`, 'gm'), ''));
      await box.write('docker.log', '');
      await box.write('bin/curl', "#!/bin/bash\ngrep -q '/fail\"$' && touch failed-ping\n");
      const before = await readdir(box.path('var/backups'));
      const result = await box.exec('scripts/backup/backup.sh');
      expect(result.ok).toBe(false);
      expect(result.output).toContain(missing === 'both' ? 'BACKUP_KEY_FILE' : missing);
      expect(existsSync(box.path('failed-ping'))).toBe(true);
      expect(await box.read('docker.log')).toBe('');
      expect(await readdir(box.path('var/backups'))).toEqual(before);
    },
  );

  it('ignores inherited settings throughout deployment and scheduled backup', async () => {
    const box = await installed();
    const env = {
      COMPOSE_EXTRA_FILE: 'docker-compose.test.yml',
      COMPOSE_PROJECT_NAME: 'wedding-test',
      RELEASE_DIR: box.path('wrong'),
      BACKUP_DIR: box.path('wrong'),
      BACKUP_KEY_FILE: '/missing',
      BACKUP_S3_BUCKET: 'wrong',
      IMAGE_PREFIX: 'foreign',
      POSTGRES_PASSWORD: 'wrong',
      DOCKER_HOST: 'tcp://wrong',
      SITE_ADDRESS: 'wrong.example',
    };
    const result = await box.run(release, 'deploy', env);
    expect(result.ok, result.output).toBe(true);
    expect((await box.exec('scripts/backup/backup.sh', env)).ok).toBe(true);
    expect(await box.pointers()).toEqual([release, '']);
    expect(existsSync(box.path('wrong'))).toBe(false);
    expect(await box.read('docker.log')).not.toMatch(/wrong|docker-compose.test/);
  });

  it('replaces missing local images by saved digest before deploy and rollback', async () => {
    const box = await installed();
    const original = proof();
    original.images.worker = 'sha256:' + 'f'.repeat(64);
    expect((await box.run(release, 'deploy', { MANIFEST: JSON.stringify(original) })).ok).toBe(
      true,
    );
    for (const [current, tag, operation] of [
      [release, second, 'deploy'],
      [second, release, 'rollback'],
    ] as const) {
      const local = prefix + '-worker:' + current;
      await rm(box.path('images/' + local.split('/').pop()));
      await box.write('docker.log', '');
      const result = await box.run(tag, operation);
      expect(result.ok, result.output).toBe(true);
      const saved = current === release ? original : proof(second);
      const ref = prefix + '-worker@' + saved.images.worker;
      const calls = await box.read('docker.log');
      expect(calls.slice(0, calls.indexOf(' up -d'))).toContain('tag ' + ref + ' ' + local);
      expect(calls.split('pull --quiet ' + ref)).toHaveLength(2);
    }
  });

  it('keeps plain release files readable through interrupted conversion and retry', async () => {
    const box = await installed();
    await box.write(state + 'current', second + '\n');
    await box.write(state + 'previous', release + '\n');
    await box.write(state + second + '.json', JSON.stringify(proof(second)));
    await box.write(
      'bin/mv',
      `#!/bin/bash
if [[ \${!#} == */previous ]]; then exit 1; fi
exec /usr/bin/mv "$@"
`,
    );
    expect((await box.run(third)).ok).toBe(false);
    expect(await box.pointers()).toEqual([second, release]);
    expect(await box.read('running')).toBe(second + '\n');
    await rm(box.path('bin/mv'));
    expect((await box.run(third)).ok).toBe(true);
    expect(await box.pointers()).toEqual([third, second]);
  });

  it.each(['deploy', 'rollback'])(
    'recovers when %s cannot publish the release pair',
    async (operation) => {
      const box = await installed();
      expect((await box.run(release)).ok).toBe(true);
      expect((await box.run(second)).ok).toBe(true);
      await box.write(
        'bin/mv',
        `#!/bin/bash
case "\${!#}" in */current|*/active) exit 1 ;; esac
exec /usr/bin/mv "$@"
`,
      );
      const result = await box.run(operation === 'deploy' ? third : release, operation);
      expect(result.ok).toBe(false);
      expect(await box.pointers()).toEqual([second, release]);
      expect(await box.read('running')).toBe(second + '\n');
      expect(existsSync(box.path(state + 'recovery-failed'))).toBe(false);
    },
  );

  it.each(['deploy', 'rollback'])(
    'finishes %s recovery when stderr has no reader',
    async (operation) => {
      const box = await installed();
      expect((await box.run(release)).ok).toBe(true);
      expect((await box.run(second)).ok).toBe(true);
      const tag = operation === 'deploy' ? third : release;
      await box.write('disconnected', '');
      const result = await box.run(tag, operation, { FAIL_SMOKE: tag }, true);
      expect(result.ok).toBe(false);
      expect(await box.read('running')).toBe(second + '\n');
      expect(await box.pointers()).toEqual([second, release]);
      const log = state + 'failed-' + tag + '.log';
      expect((await stat(box.path(log))).mode & 0o777).toBe(0o600);
      expect(await box.read(log)).toContain('private log');
    },
  );

  it('stops an unconfirmed site even if both SSH and diagnostic logging fail', async () => {
    const box = await installed();
    await box.write('bin/mktemp', '#!/bin/bash\nexit 1\n', 0o755);
    const result = await box.run(release, 'deploy', { FAIL_SMOKE: release }, true);
    expect(result.ok).toBe(false);
    expect(await box.read('running')).toBe('stopped\n');
    expect(existsSync(box.path(state + 'current'))).toBe(false);
  });

  it('chooses the most recent verified local worker without publishing a release', async () => {
    const box = await installed();
    expect((await box.run(release)).ok).toBe(true);
    const pointers = await box.pointers();
    for (const [i, tag] of [third, second, 'd'.repeat(40)].entries()) {
      const path = state + tag + '.json';
      await box.write(path, JSON.stringify(proof(tag)));
      await utimes(box.path(path), 100 + i, 100 + i);
      if (i < 2) await box.write('images/wedding-planner-production-worker:' + tag, 'local');
    }
    await box.write('var/backups/test.dump', 'copy');
    const probe = async (bad: string) => {
      await box.controls({ OLD: release, BAD_TAG: bad });
      await box.write('docker.log', '');
      // The fixture deliberately stops at journal preflight.
      const result = await box.exec('scripts/backup/restore.sh', { RESTORE_DB: 'drill' }, [
        'var/backups/test.dump',
        '--without-files',
      ]);
      expect(result.ok).toBe(false);
      expect(await box.pointers()).toEqual(pointers);
      expect(await box.read('running')).toBe(release + '\n');
      const log = await box.read('docker.log');
      expect(log).not.toMatch(/ pull | build | tag | up | stop /);
      return { log, output: result.output };
    };
    const selected = await probe('');
    expect(selected.output).toContain('Using local worker release ' + second);
    expect(selected.log).toMatch(new RegExp(second + ' compose .*files.cli.js check --journals'));
    const refused = await probe('1');
    expect(refused.output).toContain('images.worker');
    expect(refused.log).not.toContain('files.cli.js check');
  });

  it('timestamps backups and selects the newest restore journal only after locking', async () => {
    const box = await installed();
    expect((await box.run(release)).ok).toBe(true);
    await box.write(
      'bin/flock',
      `#!/bin/bash
/usr/bin/flock "$@" || exit 1
if [ "$1" = 8 ]; then
  touch locked
  if [ -f restoring ]; then echo newest >var/backups/journal-99999999.jsonl; fi
fi
`,
      0o755,
    );
    await box.write(
      'bin/date',
      `#!/bin/bash
if [[ "$*" == *%N* && ! -f locked ]]; then exit 1; fi
exec /usr/bin/date "$@"
`,
      0o755,
    );
    await box.write(
      'bin/realpath',
      '#!/bin/bash\n[ -f locked ] || exit 1\nexec /usr/bin/realpath "$@"\n',
      0o755,
    );
    const result = await box.exec('scripts/backup/backup.sh');
    expect(result.ok, result.output).toBe(true);
    await rm(box.path('locked'));
    await box.write('restoring', '');
    await box.write('var/backups/test.dump', 'copy');
    const restored = await box.exec('scripts/backup/restore.sh', { RESTORE_DB: 'drill' }, [
      'var/backups/test.dump',
      '--without-files',
    ]);
    expect(restored.ok).toBe(false);
    expect(await box.read('checked')).toBe('newest\n');
  });

  it('serializes two releases with the nightly backup without deadlocking nested backups', async () => {
    const box = await installed();
    expect((await box.run(release)).ok).toBe(true);
    await box.write('order', '');
    const results = await Promise.all([
      box.run(second),
      box.run(third),
      box.exec('scripts/backup/backup.sh'),
    ]);
    for (const result of results) expect(result.ok, result.output).toBe(true);
    expect((await box.pointers()).sort()).toEqual([second, third]);
    const order = (await box.read('order')).trim().split('\n');
    expect(order.filter((line) => line.startsWith('start'))).toHaveLength(3);
    for (const [i, line] of order.entries())
      if (line.startsWith('start')) expect(order[i + 1]).toBe(line.replace('start', 'end'));
  });
});

describe('a server that refuses the network setting of Caddy', { timeout: 30_000 }, () => {
  const refused = { REFUSE: 'net.ipv4.tcp_rmem' };
  const probes = (log: string) =>
    log.split('\n').filter((line) => / ?run --rm --pull never --network /.test(line));
  const untouched = /pg_dump| up | stop /;

  async function upgrade() {
    const box = await stand();
    await box.write(state + 'current', 'r2\n');
    await box.write(state + 'previous', 'r1\n');
    await box.write('running', 'r2\n');
    // Any call here would mean the deploy went on to the rollback path.
    await box.write('scripts/deploy/rollback.sh', '#!/bin/bash\ntouch "$BOX/rolled-back"\n', 0o755);
    return box;
  }

  it('stops a stand deploy before the backup, the migrations and the rollback', async () => {
    const box = await upgrade();
    await box.controls(refused);
    const result = await box.deploy();
    expect(result.ok).toBe(false);
    expect(result.output).toContain(`this server refuses the network setting of Caddy ${setting}`);
    expect(result.output).toContain('open /proc/sys/net/ipv4/tcp_rmem: no such file or directory');
    expect(result.output).toContain('the running release was not touched');
    const log = await box.read('docker.log');
    expect(probes(log)).toEqual([
      `run --rm --pull never --network bridge --sysctl ${setting} --entrypoint true wedding-planner-migrate:r3`,
      'run --rm --pull never --network bridge --entrypoint true wedding-planner-migrate:r3',
    ]);
    expect(log).not.toMatch(untouched);
    expect(existsSync(box.path('rolled-back'))).toBe(false);
    expect(await box.read(state + 'current')).toBe('r2\n');
    expect(await box.read('running')).toBe('r2\n');
  });

  it('stops the first deploy on an empty stand without starting or stopping anything', async () => {
    const box = await stand();
    await box.controls(refused);
    const result = await box.deploy();
    expect(result.ok).toBe(false);
    expect(result.output).toContain(`refuses the network setting of Caddy ${setting}`);
    expect(await box.read('docker.log')).not.toMatch(untouched);
    expect(existsSync(box.path('running'))).toBe(false);
    expect(await readdir(box.path(state))).toEqual([]);
  });

  it('checks only the settings of Caddy, once, after the build and before the backup', async () => {
    const box = await upgrade();
    const result = await box.deploy();
    expect(result.ok, result.output).toBe(true);
    const log = await box.read('docker.log');
    expect(probes(log)).toEqual([
      `run --rm --pull never --network bridge --sysctl ${setting} --entrypoint true wedding-planner-migrate:r3`,
    ]);
    expect(log).toMatch(
      / build\n[\s\S]*run --rm --pull never --network [\s\S]* pg_dump [\s\S]* up /,
    );
    expect(log).not.toContain('somaxconn');
  });

  it('starts no container when Caddy has no such setting, and uses its kind of network', async () => {
    const box = await upgrade();
    await box.write('config.json', composeConfig({}));
    expect((await box.deploy()).ok).toBe(true);
    expect(probes(await box.read('docker.log'))).toEqual([]);
    await box.write('config.json', composeConfig({ network_mode: 'host', sysctls: { a: '1' } }));
    await box.write('docker.log', '');
    expect((await box.deploy()).ok).toBe(true);
    expect(probes(await box.read('docker.log'))).toEqual([
      'run --rm --pull never --network host --sysctl a=1 --entrypoint true wedding-planner-migrate:r3',
    ]);
  });

  it.each([
    ['Docker does not answer', { NO_DOCKER: '1' }, 'Docker does not answer'],
    [
      'the image is missing',
      { GONE: 'wedding-planner-migrate:r3' },
      'image wedding-planner-migrate:r3 is not here',
    ],
    [
      'Docker starts nothing',
      { NO_START: '1' },
      'Docker cannot start a container from wedding-planner-migrate:r3',
    ],
    ['Compose cannot say', { NO_CONFIG: '1' }, 'cannot read the settings of caddy'],
  ])('tells a refused setting from a failure when %s', async (_case, env, message) => {
    const box = await upgrade();
    await box.controls(env);
    const result = await box.deploy();
    expect(result.ok).toBe(false);
    expect(result.output).toContain(message);
    expect(result.output).toContain('The running release was not touched');
    expect(result.output).not.toContain('refuses the network setting');
    expect(await box.read('docker.log')).not.toMatch(untouched);
    expect(existsSync(box.path('rolled-back'))).toBe(false);
  });

  it.each([0, 1])('reads through the last write of Compose (exit %i)', async (status) => {
    const box = await upgrade();
    const config = composeConfig();
    const split = config.indexOf('    "web":');
    // Fill mawk's input buffer so it sees the end of Caddy before the second write.
    await box.write('config.json', config.slice(0, split) + ' '.repeat(8192) + '\n');
    await box.write('config-tail', config.slice(split));
    const result = await box.deploy({ CONFIG_STATUS: String(status) });
    expect(existsSync(box.path('config-complete'))).toBe(true);
    const log = await box.read('docker.log');
    expect(result.ok, result.output).toBe(status === 0);
    if (status === 0) {
      expect(probes(log)).toEqual([
        `run --rm --pull never --network bridge --sysctl ${setting} --entrypoint true wedding-planner-migrate:r3`,
      ]);
    } else {
      expect(result.output).toContain('cannot read the settings of caddy');
      expect(log).not.toMatch(untouched);
      expect(probes(log)).toEqual([]);
    }
  });

  it('stops when only a volume is named caddy', async () => {
    const box = await upgrade();
    await box.write('config.json', JSON.stringify({ services: {}, volumes }, null, 2));
    const result = await box.deploy();
    expect(result.ok).toBe(false);
    expect(result.output).toContain('cannot read the settings of caddy');
    expect(await box.read('docker.log')).not.toMatch(untouched);
  });

  it('stops on a setting it cannot read rather than skip the check', async () => {
    const box = await upgrade();
    await box.write('config.json', composeConfig({ sysctls: { a: 'say "1"' } }));
    const result = await box.deploy();
    expect(result.ok).toBe(false);
    expect(result.output).toContain('cannot read the settings of caddy');
    expect(probes(await box.read('docker.log'))).toEqual([]);
  });

  it('stops a production deploy before the backup and keeps the running release', async () => {
    const box = await installed();
    expect((await box.run(release)).ok).toBe(true);
    await box.write('docker.log', '');
    const result = await box.run(second, 'deploy', refused);
    expect(result.ok).toBe(false);
    expect(result.output).toContain(`refuses the network setting of Caddy ${setting}`);
    expect(result.output).toContain('the running release was not touched');
    expect(result.output).not.toContain('Release ' + second + ' failed');
    const log = await box.read('docker.log');
    expect(log).toContain(
      `${second} run --rm --pull never --network bridge --sysctl ${setting} --entrypoint true ${prefix}-migrate:${second}`,
    );
    expect(log).not.toMatch(untouched);
    expect(await box.pointers()).toEqual([release, '']);
    expect(await box.read('running')).toBe(release + '\n');
    for (const name of [second + '.json', second + '.json.new', `failed-${second}.log`])
      expect(existsSync(box.path(state + name))).toBe(false);
  });

  it('stops the first production deploy without starting, stopping or recording anything', async () => {
    const box = await installed();
    const result = await box.run(release, 'deploy', refused);
    expect(result.ok).toBe(false);
    expect(result.output).toContain(`refuses the network setting of Caddy ${setting}`);
    expect(await box.read('docker.log')).not.toMatch(untouched);
    expect(existsSync(box.path('running'))).toBe(false);
    expect(existsSync(box.path(state + 'current'))).toBe(false);
    expect(existsSync(box.path(state + 'first-backup.log'))).toBe(false);
  });

  async function rolling() {
    const box = await installed();
    for (const tag of [release, second]) expect((await box.run(tag)).ok).toBe(true);
    await box.write('docker.log', '');
    return box;
  }

  it('rolls production back with the running Caddy kept as it started', async () => {
    const box = await rolling();
    const result = await box.run(release, 'rollback', refused);
    expect(result.ok, result.output).toBe(true);
    expect(result.output).toContain('Caddy keeps running with the settings it started with');
    const log = await box.read('docker.log');
    expect(log).toContain(`${release} compose`);
    expect(log).toMatch(/ up -d --wait --no-build --pull never --no-deps api worker web\n/);
    expect(log).not.toContain('force-recreate caddy');
    expect(log).toContain(
      `${release} inspect --format {{range .Config.Env}}{{if eq (index (split . "=") 0) "INTERNAL_API_SECRET"}}yes{{end}}{{end}} caddy\n`,
    );
    expect(await box.pointers()).toEqual([release, second]);
  });

  it.each([
    [
      'was started without INTERNAL_API_SECRET',
      'old',
      'the running Caddy was started by an earlier release without INTERNAL_API_SECRET',
    ],
    ['cannot be read', 'gone', 'Docker cannot say which settings the running Caddy has'],
  ])('refuses a production rollback behind a Caddy that %s', async (_case, caddy, message) => {
    const box = await rolling();
    await box.write('caddy-env', caddy);
    const result = await box.run(release, 'rollback', refused);
    expect(result.ok).toBe(false);
    expect(result.output).toContain(message);
    expect(result.output).toContain('the rollback stopped before changing anything');
    expect(result.output).not.toContain('No such container');
    expect(await box.read('docker.log')).not.toMatch(untouched);
    expect(await box.pointers()).toEqual([second, release]);
    expect(existsSync(box.path(state + `failed-${release}.log`))).toBe(false);
  });

  it('recovers a failed production rollback with the running Caddy kept', async () => {
    const box = await rolling();
    const result = await box.run(release, 'rollback', { ...refused, FAIL_SMOKE: release });
    expect(result.ok).toBe(false);
    expect(await box.pointers()).toEqual([second, release]);
    expect(await box.read('running')).toBe(second + '\n');
    expect(existsSync(box.path(state + 'recovery-failed'))).toBe(false);
    const log = await box.read('docker.log');
    expect(log).not.toContain('force-recreate caddy');
    expect(log.match(/ inspect --format \{\{range \.Config\.Env\}\}/g)).toHaveLength(2);
    expect(await box.read(state + `failed-${release}.log`)).toContain(
      'Caddy keeps running with the settings it started with',
    );
  });

  it('refuses a production rollback that cannot start Caddy before it changes anything', async () => {
    const box = await rolling();
    const result = await box.run(release, 'rollback', { ...refused, CADDY_DOWN: '1' });
    expect(result.ok).toBe(false);
    expect(result.output).toContain(`refuses the network setting of Caddy ${setting}`);
    expect(result.output).toContain('the rollback stopped before changing anything');
    expect(await box.read('docker.log')).not.toMatch(untouched);
    expect(await box.pointers()).toEqual([second, release]);
    expect(existsSync(box.path(state + `failed-${release}.log`))).toBe(false);
  });

  it.each([
    ['accepts the setting', composeConfig(), 1],
    ['has no such setting', composeConfig({}), 0],
  ])(
    'recreates Caddy on a production rollback when the server %s',
    async (_case, config, count) => {
      const box = await rolling();
      await box.write('config.json', config);
      const result = await box.run(release, 'rollback');
      expect(result.ok, result.output).toBe(true);
      const log = await box.read('docker.log');
      expect(probes(log)).toHaveLength(count);
      expect(log).toContain('--no-deps --force-recreate caddy\n');
    },
  );

  it('stops a production rollback when the image to check with is missing', async () => {
    const box = await rolling();
    const result = await box.run(release, 'rollback', { GONE: `${prefix}-migrate:${release}` });
    expect(result.ok).toBe(false);
    expect(result.output).toContain(`image ${prefix}-migrate:${release} is not here`);
    expect(await box.read('docker.log')).not.toMatch(untouched);
    expect(await box.pointers()).toEqual([second, release]);
  });

  it('leaves a stand rollback as it was: Caddy is not touched there', async () => {
    const box = await stand();
    await box.write(state + 'current', 'r2\n');
    await box.write(state + 'previous', 'r1\n');
    await box.controls(refused);
    const result = await box.exec('scripts/deploy/rollback.sh', {}, ['r1']);
    expect(result.ok, result.output).toBe(true);
    const log = await box.read('docker.log');
    expect(probes(log)).toEqual([]);
    expect(log).toContain('--no-deps api worker web');
  });
});
