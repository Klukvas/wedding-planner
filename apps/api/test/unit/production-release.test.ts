import { existsSync } from 'node:fs';
import { cp, mkdir, readdir, rm, stat, symlink } from 'node:fs/promises';
import { fromRoot } from '@wp/config/paths';
import { afterEach, describe, expect, it } from 'vitest';
import { proof, release, repository, runner, services } from './script-fixtures.js';

const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

const docker = `#!/bin/bash
set -e
BOX=$(dirname "$(dirname "$0")")
source "$BOX/controls"
if [[ $COMPOSE_PROJECT_NAME || $COMPOSE_EXTRA_FILE || $POSTGRES_PASSWORD || $BACKUP_DIR || $DOCKER_HOST ]]; then exit 48; fi
echo "$IMAGE_TAG $*" >>"$BOX/docker.log"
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
  *'journal.cli.js export'*)
    echo "end $IMAGE_TAG" >>"$BOX/order"
    if [ "$NOT_SYNCED" ]; then echo 'Not synced: error' >&2; fi
    echo '{}' ;;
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
  await box.write('bin/flock', '#!/bin/bash\nexit 0\n', 0o755);
  await rm(box.path('bin/mv'));
  await box.write('docker.log', '');
  await box.write(
    'bin/docker',
    `#!/bin/bash
BOX=$(dirname "$(dirname "$0")")
echo "$*" >>"$BOX/docker.log"
case "$*" in
  'ps '*com.docker.compose.project=*) if [ -f "$BOX/running" ]; then echo caddy; fi ;;
  *' cp caddy:'*) [ -f "$BOX/running" ] && echo certificate >"\${!#}" ;;
  *' pg_dump '*) echo dump ;;
  *' pg_restore '*) cat >/dev/null ;;
  *' up '*) echo "$IMAGE_TAG" >"$BOX/running" ;;
  *' stop '*) echo stopped >"$BOX/running" ;;
esac
`,
  );
  const deploy = (env = {}) => box.exec('scripts/deploy/deploy.sh', env, ['r3']);
  return { ...box, deploy };
}

describe('release state on a stand', () => {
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
      `printf '%s\\n' test deploy ${release} site.example registry owner '' token | bash receive`,
    ]);
    expect(result.ok).toBe(false);
    expect(result.output).toContain('custom/current');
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
});

describe('settings without the test overlay', () => {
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
  return { ...box, run, pointers };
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

  it('reports the first backup failure separately, leaving the confirmed site live', async () => {
    const box = await installed();
    const result = await box.run(release, 'deploy', { NOT_SYNCED: '1' });
    expect(result.ok).toBe(false);
    expect(result.output).toContain('release is live');
    expect(await box.pointers()).toEqual([release, '']);
    expect(await box.read('running')).toBe(release + '\n');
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
