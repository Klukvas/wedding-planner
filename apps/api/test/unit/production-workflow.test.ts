import { existsSync } from 'node:fs';
import { cp, mkdir, readFile, rm, stat } from 'node:fs/promises';
import { fromRoot } from '@wp/config/paths';
import { afterEach, describe, expect, it } from 'vitest';
import { fileWorker, proof, release, runner, second, services, third } from './script-fixtures.js';

const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

// Answers from the checkout copy. OLD_RELEASE stands for a release made before creem-setup.sh:
// like the real git, it fails on that path. EXTRA slips one more file into the archive. HISTORY
// is main, newest first, and HEAD is GITHUB_SHA. "^X^@" (not the parents of X) keeps X itself.
// ORIGIN_MAIN is origin/main (GITHUB_SHA unless set; empty: missing).
const git = `#!/bin/bash
echo "$*" >>"$BOX/git.log"
if [ "$1" = rev-parse ]; then
  case "$*" in
    *origin/main*) [ -n "\${ORIGIN_MAIN-$GITHUB_SHA}" ] || exit 1; echo "\${ORIGIN_MAIN-$GITHUB_SHA}" ;;
    *) echo "$GITHUB_SHA" ;;
  esac
  exit
fi
if [ "$1" = rev-list ]; then
  from=$2
  if [ "$from" = HEAD ]; then from=$GITHUB_SHA; fi
  stop=\${3#^}
  keep=
  if [ "$stop" != "\${stop%^@}" ]; then stop=\${stop%^@}; keep=1; fi
  found=
  for commit in $HISTORY; do
    if [ "$commit" = "$from" ]; then found=1; fi
    if [ -n "$stop" ] && [ "$commit" = "$stop" ]; then
      if [ -n "$found" ] && [ -n "$keep" ]; then echo "$commit"; fi
      break
    fi
    if [ -n "$found" ]; then echo "$commit"; fi
  done
  [ -n "$found" ] || { echo "fatal: bad revision '$from'" >&2; exit 128; }
  exit
fi
missing() { [ -n "\${OLD_RELEASE:-}" ] && [ "$1" = scripts/deploy/creem-setup.sh ]; }
if [ "$1" = cat-file ] && [ "$2" = -e ]; then
  path=\${3#*:}
  if missing "$path"; then exit 128; fi
  [ -e "$path" ]
  exit
fi
[ "$1" = archive ] || exit 1
shift 2
for path; do
  if missing "$path"; then echo "fatal: pathspec '$path' did not match any files" >&2; exit 128; fi
done
tar cf - "$@" \${EXTRA:+"$EXTRA"}
`;
const ssh = `#!/bin/bash
set -eu
echo "$*" >>"$BOX/ssh.log"
[[ "$*" == *StrictHostKeyChecking=yes* && "$*" == *IdentitiesOnly=yes* ]] || exit 39
[ -z "\${WRONG_KEY:-}" ] || exit 40
export HOME=$BOX
unset MANIFEST REGISTRY_TOKEN SSH_KEY IMAGE_PREFIX
if [ "\${TARGET:-test}" = test ]; then
  header=()
  for line in 1 2 3 4 5 6 7 8 9; do IFS= read -r 'header[line - 1]'; done
  [ "\${header[8]}" = test-token ] || exit 41
  echo "\${header[6]}" >"$BOX/stand-data"
  echo "\${header[7]}" >"$BOX/allowed"
  { printf '%s\\n' "\${header[@]}"; cat; } | sh -c "\${!#}"
  exit
fi
exec sh -c "\${!#}"
`;
const docker = `#!/bin/bash
echo "$*" >>"$BOX/docker.log"
case "$*" in
  'login '*) [ "$(cat)" = test-token ] ;;
  *' ps --all --quiet '*) echo "\${!#}" ;;
  'image inspect --format '*)
    if [[ "$*" == *'{{.Os}}'* ]]; then echo 'id linux/amd64'; else echo id; fi ;;
  'inspect --format '*) if [ "$4" = "$WRONG" ]; then echo bad; else echo id; fi ;;
  *' logs '*) echo private ;;
  *' pg_restore '*) cat >/dev/null ;;
${fileWorker}
  *' config --format json caddy')
    printf '%s\\n' '{' '  "services": {' '    "caddy": {' '      "sysctls": {' \\
      '        "net.ipv4.tcp_rmem": "4096 65536 262144"' '      }' '    }' '  }' '}' ;;
esac
`;

async function fixture() {
  const box = await runner(dirs);
  await mkdir(box.path('checkout/scripts'), { recursive: true });
  for (const dir of ['deploy', 'smoke', 'backup'])
    await cp(fromRoot('scripts/' + dir), box.path('checkout/scripts/' + dir), { recursive: true });
  await mkdir(box.path('checkout/deploy'));
  for (const path of [
    'deploy/Caddyfile',
    'deploy/Caddyfile.test',
    'docker-compose.prod.yml',
    'docker-compose.test.yml',
  ])
    await box.write('checkout/' + path, 'from archive');
  const receiver = 'checkout/scripts/deploy/receive.sh';
  await box.write(receiver, (await box.read(receiver)).replace('/opt/wedding-planner', box.root));
  await box.write('bin/git', git, 0o755);
  await box.write('bin/ssh', ssh, 0o755);
  // Locking is tested on the server scripts; macOS has no flock.
  await box.write('bin/flock', '#!/bin/bash\nexit 0\n', 0o755);
  // script: a wrapper of remote.sh, to see its exit code.
  const remote = (env = {}, script = 'checkout/scripts/deploy/remote.sh') =>
    box.exec(script, {
      SERVER: 'deploy@server.example',
      SITE_ADDRESS: 'site.example',
      SSH_KEY: 'test-secret',
      SSH_KNOWN_HOSTS: 'server.example key',
      REGISTRY_TOKEN: 'test-token',
      REGISTRY_USER: 'owner',
      TARGET: 'production',
      GITHUB_SHA: third,
      HISTORY: [third, second, release].join(' '),
      ...env,
    });
  return { ...box, remote };
}

// A manual run of deploy.yml, after select chose the release.
const dispatched = {
  TARGET: undefined,
  GITHUB_ACTIONS: 'true',
  RELEASE: release,
  ROLLBACK_TO: '',
  MANIFEST: JSON.stringify(proof()),
};
const byHand = { TARGET: 'test', RELEASE: '', MANIFEST: '' };

// A stand that runs deploy.sh on the stub Docker, so that the release state is real.
async function stand() {
  const box = await fixture();
  await box.write('bin/docker', docker, 0o755);
  await box.write(
    '.env.production',
    'COMPOSE_EXTRA_FILE=docker-compose.test.yml\nCOMPOSE_PROJECT_NAME=wedding-test\nSITE_ADDRESS=site.example\nWEB_ORIGIN=https://site.example\n',
  );
  await box.write(
    'checkout/scripts/deploy/test-stand.sh',
    '#!/bin/bash\nexec scripts/deploy/deploy.sh "$2"\n',
  );
  await box.write('checkout/scripts/smoke/smoke.sh', '#!/bin/bash\n[ -z "$BAD_SMOKE" ]\n');
  await box.write('checkout/scripts/deploy/rollback.sh', '#!/bin/bash\necho "$1" >rollback\n');
  await mkdir(box.path('var/releases'), { recursive: true });
  const running = async () => (await box.read('var/releases/current')).trim();
  return { ...box, running };
}

describe('SSH handoff', { timeout: 30_000 }, () => {
  it('refuses missing settings, SSH options and invalid targets before SSH', async () => {
    const box = await fixture();
    for (const SERVER of ['-i@host', 'user@-host', 'user@host -i file', '@host', 'user@'])
      expect((await box.remote({ SERVER })).ok).toBe(false);
    for (const name of [
      'TARGET',
      'SSH_KEY',
      'SSH_KNOWN_HOSTS',
      'SITE_ADDRESS',
      'REGISTRY_TOKEN',
      'MANIFEST',
    ])
      expect((await box.remote({ [name]: '' })).ok).toBe(false);
    expect(existsSync(box.path('ssh.log'))).toBe(false);
    expect((await box.remote({ WRONG_KEY: '1' })).ok).toBe(false);
    const sshCall = await box.read('ssh.log');
    expect(sshCall).not.toMatch(/test-secret|test-token/);
    expect(sshCall).toContain('UserKnownHostsFile=');
  });

  it('checks both targets and domains before unpacking or rolling back', async () => {
    const box = await fixture();
    const setup = await box.run(box.answers);
    expect(setup.ok, setup.output).toBe(true);
    const settings = await box.read('.env.production');
    for (const env of [{ SITE_ADDRESS: 'wrong.example' }, { ...byHand, TARGET: undefined }]) {
      expect((await box.remote(env)).ok).toBe(false);
      expect((await box.remote({ ...env, OPERATION: 'rollback', ROLLBACK_TO: release })).ok).toBe(
        false,
      );
    }
    expect(await box.read('.env.production')).toBe(settings);
    await box.write(
      '.env.production',
      'COMPOSE_EXTRA_FILE=docker-compose.test.yml\nSITE_ADDRESS=site.example\n',
    );
    for (const OPERATION of ['deploy', 'rollback'])
      expect((await box.remote({ OPERATION })).ok).toBe(false);
    expect(existsSync(box.path('docker-compose.prod.yml'))).toBe(false);
    expect(await box.read('calls')).not.toContain('docker login');
  });

  it('sends the requested release with no synthetic scripts, never HEAD, and no archive on rollback', async () => {
    const box = await fixture();
    expect((await box.run(box.answers)).ok).toBe(true);
    await box.write('bin/docker', docker, 0o755);
    await box.write('checkout/scripts/deploy/production.sh', '#!/bin/bash\necho "$*" >received\n');
    const result = await box.remote();
    expect(result.ok, result.output).toBe(true);
    const log = await box.read('git.log');
    const archive = log.split('\n').filter((line) => line.startsWith('archive '));
    expect(archive).toHaveLength(1);
    expect(archive[0]!.startsWith('archive ' + release + ' ')).toBe(true);
    for (const script of [
      'preflight',
      'promote-images',
      'record-images',
      'remote',
      'receive',
      'release-proof',
      'select-release',
      'needs-build',
    ])
      expect(existsSync(box.path('scripts/deploy/' + script + '.sh'))).toBe(false);
    for (const file of ['caddy-logs.sh', 'caddy-log-fixture.mjs', 'caddy-routes.sh', 'stack.sh'])
      expect(existsSync(box.path('scripts/smoke/' + file))).toBe(false);
    expect(await box.read('received')).toContain('deploy ' + release);
    expect(await box.read('docker-compose.prod.yml')).toBe('from archive');
    expect((await box.remote({ OPERATION: 'rollback', MANIFEST: '' })).ok).toBe(true);
    expect((await box.read('git.log')).slice(log.length)).not.toContain('archive');
    expect(await box.read('received')).toContain('rollback ' + release);
  });

  it('ships creem-setup.sh executable and still deploys a release made before it', async () => {
    const box = await fixture();
    expect((await box.run(box.answers)).ok).toBe(true);
    await box.write('bin/docker', docker, 0o755);
    await box.write('checkout/scripts/deploy/production.sh', '#!/bin/bash\necho "$*" >received\n');
    const script = 'scripts/deploy/creem-setup.sh';
    expect(existsSync(box.path(script))).toBe(false);
    const result = await box.remote();
    expect(result.ok, result.output).toBe(true);
    const log = await box.read('git.log');
    expect(log).toContain('cat-file -e ' + release + ':' + script + '\n');
    expect(log).toMatch(new RegExp('^archive ' + release + ' .*' + script + '$', 'm'));
    expect(await box.read(script)).toBe(await readFile(fromRoot(script), 'utf8'));
    expect((await stat(box.path(script))).mode & 0o100).toBe(0o100);

    await rm(box.path(script));
    await rm(box.path('received'));
    const old = await box.remote({ OLD_RELEASE: '1' });
    expect(old.ok, old.output).toBe(true);
    expect(old.output).not.toContain('fatal');
    const archives = (await box.read('git.log'))
      .split('\n')
      .filter((line) => line.startsWith('archive '));
    expect(archives).toHaveLength(2);
    expect(archives[1]).not.toContain('creem-setup');
    expect(existsSync(box.path(script))).toBe(false);
    expect(await box.read('received')).toContain('deploy ' + release);
  });

  it('still refuses a release file the receiver does not list', async () => {
    const box = await fixture();
    expect((await box.run(box.answers)).ok).toBe(true);
    await box.write('bin/docker', docker, 0o755);
    await box.write('checkout/scripts/deploy/production.sh', '#!/bin/bash\necho "$*" >received\n');
    await box.write('checkout/scripts/deploy/unlisted.sh', '#!/bin/bash\n', 0o755);
    const result = await box.remote({ EXTRA: 'scripts/deploy/unlisted.sh' });
    expect(result.ok).toBe(false);
    expect(result.output).toContain('unexpected release file');
    for (const path of ['scripts/deploy/unlisted.sh', 'scripts/deploy/creem-setup.sh', 'received'])
      expect(existsSync(box.path(path))).toBe(false);
  });

  it('initializes an empty stand and keeps manual deploys on tags', async () => {
    const box = await fixture();
    const receiver = 'checkout/scripts/deploy/receive.sh';
    await box.write(receiver, (await box.read(receiver)).replace(box.root, box.path('empty')));
    await box.write('bin/docker', docker, 0o755);
    await box.write(
      'checkout/scripts/deploy/test-stand.sh',
      '#!/bin/bash\necho COMPOSE_EXTRA_FILE=docker-compose.test.yml >.env.production\nexec scripts/deploy/deploy.sh "$2"\n',
    );
    await box.write('checkout/scripts/smoke/smoke.sh', '#!/bin/bash\nexit 0\n');
    const result = await box.remote(byHand);
    expect(result.ok, result.output).toBe(true);
    expect(await box.read('git.log')).toMatch(new RegExp('^archive ' + third + ' ', 'm'));
    const calls = await box.read('docker.log');
    expect(calls).toContain(' pull --quiet\n');
    expect(calls).not.toMatch(/ up [^\n]*--pull never|@sha256:/);
  });

  it.each(['releases/current', 'backups/db-old.dump', 'secrets/backup.key'])(
    'does not initialize a stand over an installation missing its settings (%s)',
    async (file) => {
      const box = await fixture();
      const receiver = 'checkout/scripts/deploy/receive.sh';
      await box.write(receiver, (await box.read(receiver)).replace(box.root, box.path('existing')));
      await mkdir(box.path('existing/var/' + file.split('/')[0]), { recursive: true });
      await box.write('existing/var/' + file, 'existing');
      const result = await box.remote(byHand);
      expect(result.ok).toBe(false);
      expect(await box.read('calls')).not.toContain('docker login');
      expect(existsSync(box.path('existing/docker-compose.prod.yml'))).toBe(false);
    },
  );

  it('repeats the checks of select before SSH, for the release and for a rollback', async () => {
    const box = await fixture();
    for (const env of [
      { GITHUB_RUN_ATTEMPT: '2' },
      { GITHUB_EVENT_NAME: 'push' },
      { GITHUB_REF: 'refs/heads/feature' },
      { ROLLBACK_TO: second },
      { RELEASE: '' },
      { RELEASE: release.toUpperCase() },
      { MANIFEST: '' },
      { MANIFEST: JSON.stringify(proof(second)) },
      { MANIFEST: JSON.stringify({ ...proof(), repository_id: '18' }) },
      { RELEASE: '', ROLLBACK_TO: second, GITHUB_RUN_ATTEMPT: '2' },
    ]) {
      const result = await box.remote({ ...dispatched, ...env });
      expect(result.ok, JSON.stringify(env)).toBe(false);
    }
    // By hand only the checked out commit or a rollback: never a manifest of the workflow.
    for (const env of [{ RELEASE: release }, { MANIFEST: JSON.stringify(proof()) }])
      expect((await box.remote({ ...byHand, ...env })).ok).toBe(false);
    expect(existsSync(box.path('ssh.log'))).toBe(false);
  });

  it('puts the chosen release, not HEAD, on the stand by its digests and writes no proof', async () => {
    const box = await stand();
    for (const extra of [{ WRONG: 'migrate' }, { BAD_SMOKE: '1' }])
      expect((await box.remote({ ...dispatched, ...extra })).ok).toBe(false);
    const result = await box.remote(dispatched);
    expect(result.ok, result.output).toBe(true);
    expect(await box.running()).toBe(release);
    const archives = (await box.read('git.log'))
      .split('\n')
      .filter((line) => line.startsWith('archive '));
    expect(archives.every((line) => line.startsWith('archive ' + release + ' '))).toBe(true);
    expect((await box.read('stand-data')).trim()).toBe(Object.values(proof().images).join(' '));
    expect((await box.read('allowed')).trim()).toBe(release);
    const calls = await box.read('docker.log');
    const beforeStart = calls.slice(0, calls.indexOf(' up -d'));
    for (const service of services) {
      const image = 'ghcr.io/klukvas/wedding-planner-' + service;
      const ref = image + '@' + proof().images[service];
      expect(beforeStart).toContain('pull --quiet ' + ref);
      expect(beforeStart).toContain('tag ' + ref + ' ' + image + ':' + release);
    }
    expect(calls).not.toMatch(/ pull --quiet\n| build /);
    for (const line of calls.split('\n').filter((call) => call.includes(' up -d')))
      expect(line).toContain('--no-build --pull never');
    expect(existsSync(box.path('checkout/release.json'))).toBe(false);
  });

  it('goes forward or repeats with release, back or in place with rollback_to, never the other way', async () => {
    const box = await stand();
    expect((await box.remote(dispatched)).ok).toBe(true);
    // The same release again.
    const again = await box.remote(dispatched);
    expect(again.ok, again.output).toBe(true);
    const newer = { ...dispatched, RELEASE: second, MANIFEST: JSON.stringify(proof(second)) };
    const forward = await box.remote(newer);
    expect(forward.ok, forward.output).toBe(true);
    expect(await box.running()).toBe(second);
    expect((await box.read('allowed')).trim()).toBe(second + ' ' + release);

    const back = await box.remote(dispatched);
    expect(back.ok).toBe(false);
    expect(back.output).toContain('does not contain the running release ' + second);
    expect(back.output).toContain('use rollback_to');
    expect(back.output).toContain('replaced on the server with test-stand.sh');
    const rollback = { ...dispatched, RELEASE: '', MANIFEST: '', ROLLBACK_TO: release };
    const returned = await box.remote(rollback);
    expect(returned.ok, returned.output).toBe(true);
    expect(await box.read('rollback')).toBe(release + '\n');
    expect((await box.read('allowed')).trim()).toBe(third + ' ' + second + ' ' + release);
    // The running release again: after a deploy and its recovery both failed, the only way to
    // restart a release that has no proof.
    const restart = await box.remote({ ...rollback, ROLLBACK_TO: second });
    expect(restart.ok, restart.output).toBe(true);
    expect(await box.read('rollback')).toBe(second + '\n');
    expect((await box.read('allowed')).trim()).toBe(third + ' ' + second);
    // A rollback cannot skip the migrations of a release that never ran.
    const ahead = await box.remote({ ...rollback, ROLLBACK_TO: third });
    expect(ahead.ok).toBe(false);
    expect(ahead.output).toContain('neither the running release ' + second + ' nor older');
    expect(ahead.output).toContain('use release');
    expect(ahead.output).toContain('replaced on the server with test-stand.sh');
    expect((await box.read('allowed')).trim()).toBe(third);
    expect(await box.running()).toBe(second);
  });

  it('by hand lists the releases a rollback allows from origin/main, not from the checkout', async () => {
    const box = await stand();
    await box.write('var/releases/current', second + '\n');
    // No deploy installed the server's copy: a rollback brings no archive.
    await box.write('scripts/deploy/rollback.sh', '#!/bin/bash\necho "$1" >rollback\n', 0o755);
    // The old release is checked out: HEAD alone would refuse the running newer one.
    const back = { ...byHand, ROLLBACK_TO: release, GITHUB_SHA: release, ORIGIN_MAIN: third };
    const result = await box.remote(back);
    expect(result.ok, result.output).toBe(true);
    expect((await box.read('allowed')).trim()).toBe(third + ' ' + second + ' ' + release);
    expect(await box.read('rollback')).toBe(release + '\n');
    await rm(box.path('rollback'));
    const log = await box.read('ssh.log');
    const missing = await box.remote({ ...back, ORIGIN_MAIN: '' });
    expect(missing.ok).toBe(false);
    expect(missing.output).toContain('origin/main is missing');
    expect(await box.read('ssh.log')).toBe(log);
    expect(existsSync(box.path('rollback'))).toBe(false);
    // A stale origin/main does not know the newer release that runs: the refusal says to fetch.
    await box.write('var/releases/current', third + '\n');
    const stale = await box.remote({ ...back, ORIGIN_MAIN: second });
    expect(stale.ok).toBe(false);
    expect(stale.output).toContain('neither the running release ' + third + ' nor older');
    expect(stale.output).toContain('run git fetch origin main and retry');
    expect(existsSync(box.path('rollback'))).toBe(false);
    // The workflow reads main itself: no such hint there.
    const dispatchedBack = { ...dispatched, RELEASE: '', MANIFEST: '', ROLLBACK_TO: third };
    await box.write('var/releases/current', second + '\n');
    const ahead = await box.remote(dispatchedBack);
    expect(ahead.ok).toBe(false);
    expect(ahead.output).not.toContain('git fetch');
  });

  it('refuses before signing in when the direction is wrong or the running tag is short', async () => {
    const box = await stand();
    const rollback = { ...dispatched, RELEASE: '', MANIFEST: '', ROLLBACK_TO: second };
    for (const [current, env, message] of [
      [second, dispatched, 'use rollback_to'],
      [release, rollback, 'use release'],
      [second, dispatched, 'outside main is replaced on the server with test-stand.sh'],
      [release, rollback, 'outside main is replaced on the server with test-stand.sh'],
      ['r1', dispatched, 'deploy on the server with test-stand.sh'],
      ['r1', rollback, 'deploy on the server with test-stand.sh'],
    ] as const) {
      await box.write('var/releases/current', current + '\n');
      const result = await box.remote(env);
      expect(result.ok).toBe(false);
      expect(result.output).toContain(message);
    }
    expect(existsSync(box.path('docker.log'))).toBe(false);
    expect(existsSync(box.path('rollback'))).toBe(false);
    expect(existsSync(box.path('docker-compose.prod.yml'))).toBe(false);
  });

  // Second runs. Release is older than it, third newer and never deployed.
  it.each([
    ['test', 'use rollback_to', 'use release', 'test-stand.sh'],
    [
      'production',
      'run the Production workflow with operation rollback',
      'run the Production workflow with operation deploy',
      '',
    ],
  ])(
    'names the way on of the %s target when the direction is wrong',
    async (target, back, ahead, hand) => {
      const box = await stand();
      await box.write('var/releases/current', second + '\n');
      if (target === 'production') {
        await box.write('.env.production', 'SITE_ADDRESS=site.example\n');
        await mkdir(box.path('scripts/deploy'), { recursive: true });
        await box.write('scripts/deploy/production-check.sh', '#!/bin/bash\nexit 0\n', 0o755);
      }
      const receiver = 'checkout/scripts/deploy/receive.sh';
      await box.write(
        'receive',
        'source checkout/scripts/deploy/lib.sh --release-checks-only\n' +
          (await box.read(receiver)),
      );
      const repo = target === 'production' ? ['owner/repo', '13'] : [];
      for (const [operation, tag, allowed, message, way] of [
        ['deploy', release, release, 'does not contain the running release ' + second, back],
        ['rollback', third, third, 'neither the running release ' + second + ' nor older', ahead],
      ]) {
        const header = [
          target,
          operation,
          tag,
          'site.example',
          'registry',
          'owner',
          ...repo,
          '',
          allowed,
        ];
        const result = await box.exec('-c', {}, [
          `printf '%s\\n' ${header.map((line) => `'${line}'`).join(' ')} token | bash receive`,
        ]);
        expect(result.ok).toBe(false);
        expect(result.output).toContain(
          message + '. To go ' + (operation === 'deploy' ? 'back' : 'forward') + ', ' + way + '.',
        );
        if (hand)
          expect(result.output).toContain('outside main is replaced on the server with ' + hand);
        else expect(result.output).not.toMatch(/test-stand|rollback_to|use release/);
      }
      expect(existsSync(box.path('docker.log'))).toBe(false);
    },
  );

  it('refuses a malformed list of allowed releases on the server', async () => {
    const box = await stand();
    await box.write('var/releases/current', release + '\n');
    const receiver = 'checkout/scripts/deploy/receive.sh';
    await box.write(
      'receive',
      'source checkout/scripts/deploy/lib.sh --release-checks-only\n' + (await box.read(receiver)),
    );
    for (const allowed of [
      '',
      release + ' ',
      ' ' + release,
      release + '  ' + second,
      release.slice(1),
      release.toUpperCase(),
      second + release,
      release + ',' + second,
      'x' + release,
    ]) {
      const header = ['test', 'deploy', release, 'site.example', 'registry', 'owner', '', allowed];
      const result = await box.exec('-c', {}, [
        `printf '%s\\n' ${header.map((line) => `'${line}'`).join(' ')} token | bash receive`,
      ]);
      expect(result.ok, allowed).toBe(false);
      expect(result.output).toMatch(/malformed list|does not contain/);
    }
    expect(existsSync(box.path('docker.log'))).toBe(false);
  });
});

// Enough Docker for the real production.sh, deploy.sh and backup.sh to reach the start. REFUSE turns
// down Caddy's setting, FAIL_PULL a download, FAIL_BACKUP the dump, FAIL_UP the start, NO_COMPOSE
// the Compose plugin, FAIL_LOGIN the registry sign-in. KILL_ON_PULL
// stops the release script and the receiver with TERM, as a stopped job or a closed session would.
const stack = `#!/bin/bash
BOX=$(dirname "$(dirname "$0")")
source "$BOX/controls"
echo "$*" >>"$BOX/docker.log"
case "$*" in
  'login '*) [ "$(cat)" = test-token ] && [ -z "$FAIL_LOGIN" ] ;;
  'compose version') [ -z "$NO_COMPOSE" ] ;;
  *' ps --all --quiet '*) echo "\${!#}" ;;
  'pull --quiet '*)
    if [ -n "$KILL_ON_PULL" ]; then kill -TERM "$PPID" $(ps -o ppid= -p "$PPID"); fi
    [ -z "$FAIL_PULL" ] ;;
  'image inspect --format '*)
    if [[ "$*" == *'{{.Os}}'* ]]; then echo 'id linux/amd64'; else echo id; fi ;;
  'inspect --format '*) echo id ;;
  *' config --format json caddy')
    printf '%s\\n' '{' '  "services": {' '    "caddy": {' '      "sysctls": {' \\
      '        "net.ipv4.tcp_rmem": "4096 65536 262144"' '      }' '    }' '  }' '}' ;;
  'run --rm --pull never --network '*)
    if [[ -n "$REFUSE" && "$*" == *--sysctl* ]]; then echo 'docker: Error response from daemon: refused' >&2; exit 125; fi ;;
  *' pg_dump '*) [ -z "$FAIL_BACKUP" ] ;;
  *' pg_restore '*) cat >/dev/null ;;
${fileWorker}
  *' up '*) [ -z "$FAIL_UP" ] ;;
esac
`;

// Every path the runner may install, as listed in remote.sh.
const shipped = [
  'deploy/Caddyfile',
  'deploy/Caddyfile.test',
  'docker-compose.prod.yml',
  'docker-compose.test.yml',
  ...[
    'deploy',
    'lib',
    'manifest',
    'production',
    'production-check',
    'production-env',
    'production-setup',
    'rollback',
    'setup-lib',
    'test-stand',
    'creem-setup',
  ].map((name) => 'scripts/deploy/' + name + '.sh'),
  'scripts/smoke/smoke.sh',
  'scripts/backup/backup.sh',
  'scripts/backup/restore.sh',
];

// The release goes forward from the one running: second contains release, so the direction rule
// lets it through on both targets. On the stand it comes from a manual run of deploy.yml.
const forward = { RELEASE: second, MANIFEST: JSON.stringify(proof(second)) };
const sent = { production: forward, test: { ...dispatched, ...forward } };
const earlier = release;

describe('a release that stops before it starts', { timeout: 30_000 }, () => {
  async function installed(target: 'production' | 'test', withCurrent = true) {
    const box = await fixture();
    if (target === 'production') {
      expect((await box.run(box.answers)).ok).toBe(true);
    } else {
      await box.write(
        '.env.production',
        'COMPOSE_EXTRA_FILE=docker-compose.test.yml\nCOMPOSE_PROJECT_NAME=wedding-test\nSITE_ADDRESS=site.example\nWEB_ORIGIN=https://site.example\n',
      );
      await box.write(
        'checkout/scripts/deploy/test-stand.sh',
        '#!/bin/bash\nexec scripts/deploy/deploy.sh "$2"\n',
        0o755,
      );
    }
    await box.write('bin/docker', stack, 0o755);
    if (withCurrent) {
      await mkdir(box.path('var/releases'), { recursive: true });
      await box.write('var/releases/current', earlier);
      await box.write('var/releases/' + earlier + '.json', JSON.stringify(proof(earlier)));
    }
    // Earlier files with their own modes. The rest of the list is not here yet.
    await mkdir(box.path('deploy'));
    await box.write('deploy/Caddyfile', 'earlier proxy', 0o604);
    await box.write('docker-compose.prod.yml', 'earlier stack', 0o640);
    await box.write('scripts/deploy/rollback.sh', 'earlier rollback', 0o750);
    await box.write('docker.log', '');
    const controls = (values: Record<string, string>) =>
      box.write(
        'controls',
        Object.entries(values)
          .map(([name, value]) => `${name}='${value}'`)
          .join('\n'),
      );
    const files = () =>
      Promise.all(
        shipped.map(async (path) =>
          existsSync(box.path(path))
            ? [path, await box.read(path), (await stat(box.path(path))).mode & 0o7777]
            : [path, null],
        ),
      );
    const deploy = (env: NodeJS.ProcessEnv = {}) => box.remote({ ...sent[target], ...env });
    return { ...box, controls, files, deploy };
  }

  const earlierFilesBack = async (box: Awaited<ReturnType<typeof installed>>) => {
    const before = await box.files();
    const result = await box.deploy();
    expect(result.ok, result.output).toBe(false);
    expect(await box.files()).toEqual(before);
    expect(result.output).toContain('the earlier files are back');
    expect(await box.read('docker.log')).not.toMatch(/ up /);
    return result;
  };

  it.each(['production', 'test'] as const)(
    'puts the earlier files back when the %s server refuses the setting, a download or the backup',
    async (target) => {
      for (const control of ['REFUSE', 'FAIL_PULL', 'FAIL_BACKUP']) {
        const box = await installed(target);
        await box.controls({ [control]: '1' });
        await earlierFilesBack(box);
        const calls = await box.read('docker.log');
        if (control === 'FAIL_BACKUP') expect(calls).toContain(' pg_dump ');
        else expect(calls).not.toContain(' pg_dump ');
      }
    },
  );

  it('puts them back when test-stand.sh stops before it runs deploy.sh', async () => {
    const box = await installed('test');
    const script = 'scripts/deploy/test-stand.sh';
    await box.write('checkout/' + script, await readFile(fromRoot(script), 'utf8'), 0o755);
    await box.controls({ NO_COMPOSE: '1' });
    const result = await earlierFilesBack(box);
    expect(result.output).toContain('Docker Compose plugin is not installed');
  });

  it('puts them back when the release is stopped by TERM before it starts', async () => {
    const box = await installed('production');
    await box.controls({ KILL_ON_PULL: '1' });
    await earlierFilesBack(box);
  });

  it('puts them back when installing the files fails halfway', async () => {
    const box = await installed('production');
    await box.controls({ STOP: 'mv', AT: '/tree/docker-compose.prod.yml', SIGNAL: 'TERM' });
    const before = await box.files();
    const result = await box.deploy();
    expect(result.ok).toBe(false);
    expect(await box.files()).toEqual(before);
    expect(result.output).toContain('the earlier files are back');
  });

  it.each(['production', 'test'] as const)(
    'keeps the files of the %s release once it has started',
    async (target) => {
      const box = await installed(target, false);
      await box.controls({ FAIL_UP: '1' });
      const result = await box.deploy();
      expect(result.ok).toBe(false);
      expect(await box.read('docker.log')).toMatch(/ up /);
      expect(result.output).not.toContain('the earlier files are back');
      for (const path of ['deploy/Caddyfile', 'deploy/Caddyfile.test', 'docker-compose.prod.yml'])
        expect(await box.read(path)).toBe('from archive');
    },
  );

  it('keeps the files of an older release that says nothing about its start', async () => {
    const box = await installed('production');
    await box.write('checkout/scripts/deploy/production.sh', '#!/bin/bash\nexit 1\n', 0o755);
    const result = await box.deploy();
    expect(result.ok).toBe(false);
    expect(result.output).not.toContain('the earlier files are back');
    expect(await box.read('docker-compose.prod.yml')).toBe('from archive');
    expect(await box.read('deploy/Caddyfile.test')).toBe('from archive');
  });

  it('leaves the files of a first deploy on an empty stand', async () => {
    const box = await fixture();
    const receiver = 'checkout/scripts/deploy/receive.sh';
    await box.write(receiver, (await box.read(receiver)).replace(box.root, box.path('empty')));
    await box.write('bin/docker', stack, 0o755);
    await box.write('controls', "REFUSE='1'");
    await box.write(
      'checkout/scripts/deploy/test-stand.sh',
      '#!/bin/bash\necho COMPOSE_EXTRA_FILE=docker-compose.test.yml >.env.production\nexec scripts/deploy/deploy.sh "$2"\n',
      0o755,
    );
    // A first deploy by hand: the checked out commit, its images by tag.
    const result = await box.remote(byHand);
    expect(result.ok).toBe(false);
    expect(result.output).toContain('refuses the network setting');
    expect(await box.read('empty/docker-compose.prod.yml')).toBe('from archive');
    expect(existsSync(box.path('empty/scripts/deploy/deploy.sh'))).toBe(true);
  });

  it.each(['production', 'test'] as const)(
    'installs nothing when the %s server refuses the direction, the settings or the sign-in',
    async (target) => {
      for (const [refusal, message] of [
        ['direction', 'does not contain the running release ' + third],
        ['settings', target === 'production' ? 'wrong production domain' : 'settings and domain'],
        ['sign-in', 'the registry refused the sign-in'],
      ] as const) {
        const box = await installed(target);
        // A newer release runs: going to second would be a step back.
        if (refusal === 'direction') await box.write('var/releases/current', third);
        if (refusal === 'sign-in') await box.controls({ FAIL_LOGIN: '1' });
        const current = await box.read('var/releases/current');
        const before = await box.files();
        const result = await box.deploy(
          refusal === 'settings' ? { SITE_ADDRESS: 'other.example' } : {},
        );
        expect(result.ok, refusal).toBe(false);
        expect(result.output, refusal).toContain(message);
        expect(result.output, refusal).not.toContain('the earlier files are back');
        expect(await box.files(), refusal).toEqual(before);
        expect(await box.read('var/releases/current')).toBe(current);
        const calls = await box.read('docker.log');
        expect(calls, refusal).not.toMatch(/pull|pg_dump| up /);
        if (refusal !== 'sign-in') expect(calls, refusal).not.toContain('login ');
      }
    },
  );

  it.each(['production', 'test'] as const)(
    'rolls back on the %s server without touching a file and passes its exit code on',
    async (target) => {
      const box = await installed(target);
      await box.write('var/releases/current', second);
      await box.write('var/releases/' + second + '.json', JSON.stringify(proof(second)));
      // The server's own scripts run the rollback. They say whether the receiver gave them a marker.
      const script = (code: number) =>
        `#!/bin/bash\necho "$* marker=\${RELEASE_MARKER-none}" >>rolled\nexit ${code}\n`;
      const entry = target === 'production' ? 'production' : 'rollback';
      const rollback =
        target === 'production'
          ? { OPERATION: 'rollback', RELEASE: release, MANIFEST: '' }
          : { ...dispatched, RELEASE: '', MANIFEST: '', ROLLBACK_TO: release };
      await box.write(
        'code.sh',
        `bash checkout/scripts/deploy/remote.sh; echo "remote exited with $?"\n`,
      );
      for (const code of [7, 0]) {
        await box.write(`scripts/deploy/${entry}.sh`, script(code), 0o750);
        const before = await box.files();
        const result = await box.remote(rollback, 'code.sh');
        expect(result.output).toContain('remote exited with ' + code);
        expect(result.output).not.toMatch(/earlier files|could not be put back/);
        expect(await box.files()).toEqual(before);
      }
      const rolled = (await box.read('rolled')).trim().split('\n');
      expect(rolled).toHaveLength(2);
      for (const line of rolled) {
        expect(line).toMatch(
          new RegExp('^' + (target === 'production' ? 'rollback ' : '') + release),
        );
        expect(line).toMatch(/ marker=none$/);
      }
      expect(await box.read('git.log')).not.toContain('archive');
      expect(await box.read('docker.log')).not.toMatch(/pull|pg_dump| up /);
    },
  );

  it('runs deploy.sh without a receiver and almost no environment as before', async () => {
    const box = await installed('test', false);
    for (const path of ['deploy/Caddyfile', 'deploy/Caddyfile.test', 'docker-compose.test.yml'])
      await box.write(path, 'stand');
    await cp(fromRoot('scripts/deploy/deploy.sh'), box.path('scripts/deploy/deploy.sh'));
    await mkdir(box.path('scripts/smoke'));
    await box.write('scripts/smoke/smoke.sh', '#!/bin/bash\nexit 0\n', 0o755);
    await box.write(
      'plain.sh',
      `exec /usr/bin/env -i PATH=${box.path('bin')}:/usr/bin:/bin bash scripts/deploy/deploy.sh r2\n`,
    );
    const plain = await box.exec('plain.sh');
    expect(plain.ok, plain.output).toBe(true);
    expect(plain.output).toContain('Deployed r2');
    expect(await box.read('var/releases/current')).toBe('r2\n');
  });
});
