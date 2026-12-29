import { existsSync } from 'node:fs';
import { cp, mkdir, readFile, rm, stat } from 'node:fs/promises';
import { fromRoot } from '@wp/config/paths';
import { afterEach, describe, expect, it } from 'vitest';
import { proof, release, runner, services } from './script-fixtures.js';

const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

// Answers from the checkout copy. OLD_RELEASE stands for a release made before creem-setup.sh:
// like the real git, it fails on that path. EXTRA slips one more file into the archive.
const git = `#!/bin/bash
echo "$*" >>"$BOX/git.log"
if [ "$1" = rev-parse ]; then echo "$GITHUB_SHA"; exit; fi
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
  mapfile -t -n 8 header
  [ "\${header[7]}" = test-token ] || exit 41
  echo "\${header[6]}" >"$BOX/stand-data"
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
  const remote = (env = {}) =>
    box.exec('checkout/scripts/deploy/remote.sh', {
      SERVER: 'deploy@server.example',
      SITE_ADDRESS: 'site.example',
      SSH_KEY: 'test-secret',
      SSH_KNOWN_HOSTS: 'server.example key',
      REGISTRY_TOKEN: 'test-token',
      REGISTRY_USER: 'owner',
      TARGET: 'production',
      GITHUB_SHA: 'b'.repeat(40),
      ...env,
    });
  return { ...box, remote };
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
    const stand = {
      TARGET: undefined,
      GITHUB_SHA: release,
      GITHUB_RUN_ID: '71',
      GITHUB_RUN_ATTEMPT: '2',
    };
    for (const env of [{ SITE_ADDRESS: 'wrong.example' }, stand]) {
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
    for (const script of ['preflight', 'promote-images', 'record-images', 'remote', 'receive'])
      expect(existsSync(box.path('scripts/deploy/' + script + '.sh'))).toBe(false);
    for (const file of ['caddy-logs.sh', 'caddy-log-fixture.mjs', 'caddy-routes.sh'])
      expect(existsSync(box.path('scripts/smoke/' + file))).toBe(false);
    expect(await box.read('received')).toContain('deploy ' + release);
    expect(await box.read('docker-compose.prod.yml')).toBe('from archive');
    expect((await box.remote({ OPERATION: 'rollback', MANIFEST: '' })).ok).toBe(true);
    expect(await box.read('git.log')).toBe(log);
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
    const result = await box.remote({ TARGET: 'test', MANIFEST: '' });
    expect(result.ok, result.output).toBe(true);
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
      const result = await box.remote({ TARGET: 'test', MANIFEST: '' });
      expect(result.ok).toBe(false);
      expect(await box.read('calls')).not.toContain('docker login');
      expect(existsSync(box.path('existing/docker-compose.prod.yml'))).toBe(false);
    },
  );

  it('only writes stand proof after smoke and matching container IDs including migrate', async () => {
    const box = await fixture();
    await box.write('bin/docker', docker, 0o755);
    const env = {
      TARGET: undefined,
      GITHUB_SHA: release,
      GITHUB_RUN_ID: '71',
      GITHUB_RUN_ATTEMPT: '2',
    };
    await box.write(
      '.env.production',
      'COMPOSE_EXTRA_FILE=docker-compose.test.yml\nCOMPOSE_PROJECT_NAME=wedding-test\nSITE_ADDRESS=site.example\nWEB_ORIGIN=https://site.example\n',
    );
    await box.write(
      'checkout/scripts/deploy/test-stand.sh',
      '#!/bin/bash\nexec scripts/deploy/deploy.sh "$2"\n',
    );
    await box.write('checkout/scripts/smoke/smoke.sh', '#!/bin/bash\n[ -z "$BAD_SMOKE" ]\n');
    for (const extra of [{ WRONG: 'migrate' }, { BAD_SMOKE: '1' }]) {
      expect((await box.remote({ ...env, ...extra })).ok).toBe(false);
      expect(existsSync(box.path('checkout/release.json'))).toBe(false);
    }
    const result = await box.remote(env);
    expect(result.ok, result.output).toBe(true);
    expect(JSON.parse(await box.read('checkout/release.json'))).toEqual(proof());
    expect((await box.read('stand-data')).trim()).toBe(Object.values(proof().images).join(' '));
    const calls = await box.read('docker.log');
    const beforeStart = calls.slice(0, calls.indexOf(' up -d'));
    for (const service of services) {
      const image = 'ghcr.io/klukvas/wedding-planner-' + service;
      const ref = image + '@' + proof().images[service];
      expect(beforeStart).toContain('pull --quiet ' + ref);
      expect(beforeStart).toContain('tag ' + ref + ' ' + image + ':' + release);
    }
    expect(beforeStart).toContain('pull --quiet postgres redis caddy mailpit');
    expect(calls).not.toMatch(/ pull --quiet\n| build /);
    for (const line of calls.split('\n').filter((call) => call.includes(' up -d')))
      expect(line).toContain('--no-build --pull never');
    await rm(box.path('checkout/release.json'));
    await box.write('scripts/deploy/rollback.sh', '#!/bin/bash\necho "$1" >rollback\n');
    expect((await box.remote({ ...env, ROLLBACK_TO: release, MANIFEST: '' })).ok).toBe(true);
    expect(await box.read('rollback')).toBe(release + '\n');
    expect(existsSync(box.path('checkout/release.json'))).toBe(false);
  });
});

// Enough Docker for the real production.sh, deploy.sh and backup.sh to reach the start. REFUSE turns
// down Caddy's setting, FAIL_PULL a download, FAIL_BACKUP the dump, FAIL_UP the start, NO_COMPOSE
// the Compose plugin. KILL_ON_PULL
// stops the release script and the receiver with TERM, as a stopped job or a closed session would.
const stack = `#!/bin/bash
BOX=$(dirname "$(dirname "$0")")
source "$BOX/controls"
echo "$*" >>"$BOX/docker.log"
case "$*" in
  'login '*) [ "$(cat)" = test-token ] ;;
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

const standRun = {
  TARGET: undefined,
  GITHUB_SHA: release,
  GITHUB_RUN_ID: '71',
  GITHUB_RUN_ATTEMPT: '2',
};
const running = 'b'.repeat(40);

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
      const tag = target === 'production' ? running : 'r1';
      await box.write('var/releases/current', tag);
      await box.write('var/releases/' + tag + '.json', JSON.stringify(proof(tag)));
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
    const deploy = () => box.remote(target === 'production' ? {} : standRun);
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
    const result = await box.remote();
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
    const result = await box.remote();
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
    const result = await box.remote({ TARGET: 'test', MANIFEST: '' });
    expect(result.ok).toBe(false);
    expect(result.output).toContain('refuses the network setting');
    expect(await box.read('empty/docker-compose.prod.yml')).toBe('from archive');
    expect(existsSync(box.path('empty/scripts/deploy/deploy.sh'))).toBe(true);
  });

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

type Node = string | { [key: string]: Node };

/**
 * Reads the block mappings of a workflow; lists and block scalars stay unread. No YAML parser is
 * installed, and the permissions of a job need nothing more.
 */
function mappings(text: string): Node {
  const lines = text
    .split('\n')
    .map((line) => line.replace(/\s+#.*$/, '').replace(/^\s*#.*$/, ''))
    .filter((line) => line.trim() !== '')
    .map((line) => ({ indent: line.length - line.trimStart().length, text: line.trim() }));
  let at = 0;
  const scalar = (value: string): Node => {
    const flow = value.match(/^\{(.*)\}$/);
    if (!flow) return value.replace(/^(['"])(.*)\1$/, '$2');
    const entries = flow[1]!.split(',').filter((entry) => entry.trim() !== '');
    return Object.fromEntries(entries.map((entry) => entry.split(':').map((part) => part.trim())));
  };
  const block = (indent: number): Node => {
    const map: { [key: string]: Node } = {};
    while (at < lines.length && lines[at]!.indent >= indent) {
      const line = lines[at++]!;
      const pair = line.text.match(/^([\w-]+):(?:\s+(.*))?$/);
      if (line.indent > indent || !pair) continue;
      const next = lines[at];
      const nested = !pair[2] && next && next.indent > indent && !next.text.startsWith('-');
      map[pair[1]!] = nested ? block(next.indent) : scalar(pair[2] ?? '');
    }
    return map;
  };
  return block(0);
}

describe('production workflow', () => {
  const job = (text: string) =>
    ((mappings(text) as Record<string, Node>).jobs as Record<string, Node>).production as Record<
      string,
      Node
    >;
  const readOnly = { contents: 'read', packages: 'read' };

  it('gives the job whose token reaches the server only contents and packages read', async () => {
    const text = await readFile(fromRoot('.github/workflows/production.yml'), 'utf8');
    expect(job(text).environment).toBe('production');
    expect(job(text).permissions).toEqual(readOnly);
    // The reader notices a right added back and a shorthand in place of the list.
    const widened = text.replace(/( +)packages: read\n/, '$1packages: read\n$1actions: read\n');
    expect(job(widened).permissions).not.toEqual(readOnly);
    expect(job('jobs:\n  production:\n    permissions: write-all\n').permissions).toBe('write-all');
  });
});
