/** Stand-ins for Docker, systemd and df that record what the status command asked them, and a world to fill them from. */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { fromRoot } from '@wp/config/paths';
import { afterEach, expect } from 'vitest';

const exec = promisify(execFile);
const SCRIPT = fromRoot('scripts/status/status.sh');

// Every tool says something private on stderr, so that a leak of any of them shows.
const FAKE_DOCKER = String.raw`#!/usr/bin/env bash
printf '%s\n' "$*" >>"$CALLS/docker"
for last; do :; done
# The stderr of docker logs is the container's own: the fixtures hold what it says.
if [ "$1" != logs ]; then echo 'zz-secret-docker-stderr guest@example.com' >&2; fi
mode=$(cat "$FAKE/docker.mode" 2>/dev/null)
case $mode in
  hang) exec sleep 30 ;;
  fail) exit 1 ;;
esac
case $1 in
  ps) cat "$FAKE/ps" ;;
  inspect)
    if [ "$2" != --format ] || [[ $3 == *Env* ]]; then echo 'SECRET=zz-secret-env'; exit 0; fi
    cat "$FAKE/inspect" ;;
  image)
    awk -v ref="$last" '$1 == ref { print $2; found = 1 } END { exit !found }' "$FAKE/images" ;;
  events) cat "$FAKE/events" ;;
  stats) cat "$FAKE/stats" ;;
  info) cat "$FAKE/root" ;;
  logs)
    service=$(cat "$FAKE/id-$last")
    cat "$FAKE/logs-$service.out" 2>/dev/null
    cat "$FAKE/logs-$service.err" >&2 2>/dev/null
    if [ -e "$FAKE/logs-$service.hang" ]; then exec sleep 30; fi ;;
  exec)
    while IFS= read -r line; do
      printf '%s\n' "$line" >>"$CALLS/redis"
      read -r verb word _ <<<"$line"
      if [ "$verb" = ECHO ]; then printf '%s\n' "$word"; continue; fi
      if answer=$(awk -F '\t' -v c="$line" '$1 == c { print $2; found = 1; exit } END { exit !found }' "$FAKE/redis"); then
        printf '%b\n' "$answer"
        continue
      fi
      case $line in
        LLEN* | ZCARD*) echo 0 ;;
        PTTL*) echo -2 ;;
        ZRANGE* | ZREVRANGE*) ;;
        *) echo ;;
      esac
    done ;;
  *) exit 1 ;;
esac
`;

const fakeTool = (name: string, body: string, failure = 1) => String.raw`#!/usr/bin/env bash
printf '%s\n' "$*" >>"$CALLS/${name}"
echo 'zz-secret-${name}-stderr +380501234567' >&2
case $(cat "$FAKE/${name}.mode" 2>/dev/null) in
  hang) exec sleep 30 ;;
  fail) exit ${failure} ;;
esac
${body}
`;

const FAKES: Record<string, string> = {
  docker: FAKE_DOCKER,
  systemctl: fakeTool(
    'systemctl',
    // Ubuntu 22.04 has systemd 249, which does not know --timestamp.
    String.raw`case " $* " in *' --timestamp'*) echo 'systemctl: unrecognized option' >&2; exit 1 ;; esac
for last; do :; done
case $last in *.timer) cat "$FAKE/timer" ;; *) cat "$FAKE/service" ;; esac`,
  ),
  journalctl: fakeTool('journalctl', String.raw`cat "$FAKE/journal"`),
  df: fakeTool(
    'df',
    String.raw`for last; do :; done
name=$(printf '%s' "$last" | sed 's|.*/||')
used=$(cat "$FAKE/df-$name" 2>/dev/null || cat "$FAKE/df")
echo 'Filesystem 1024-blocks Used Available Capacity Mounted on'
echo "/dev/zz-secret-disk 104857600 $((used * 1048576)) $(((100 - used) * 1048576)) $used% /zz-secret-mount"`,
  ),
  pgrep: fakeTool(
    'pgrep',
    String.raw`case "$*" in
  *deploy*) [ -e "$FAKE/deploying" ] ;;
  *backup*) [ -e "$FAKE/backing-up" ] ;;
  *) false ;;
esac && { echo 1; exit 0; }
echo 0
exit 1`,
    // pgrep says 1 when nothing matches; it fails with 2 or 3.
    3,
  ),
};

// Only these reach the script: a tool taken out of bin is then really missing.
const SYSTEM_TOOLS = [
  'bash',
  'env',
  'cat',
  'sleep',
  'timeout',
  'sed',
  'awk',
  'grep',
  'dirname',
  'readlink',
  'wc',
  'cmp',
  'id',
  'jq',
];

export const STRIKING = [
  'zz-secret',
  'guest@example.com',
  '+380501234567',
  'Shevchenko street 5',
  'BEGIN PRIVATE KEY',
  'sk_live_',
];

export const HOUR = 3_600_000;
export const iso = (ago: number) => new Date(Date.now() - ago).toISOString();
export const stampOf = (ago: number) => {
  const text = iso(ago);
  return `${text.slice(0, 19).replace(/[-:]/g, '')}Z.123456789`;
};
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
/** A time as systemctl show writes it under TZ=UTC and LC_ALL=C: "Fri 2027-01-01 03:30:12 UTC". */
export const systemdTime = (ms: number) => {
  const date = new Date(ms);
  return `${DAYS[date.getUTCDay()]} ${date.toISOString().slice(0, 19).replace('T', ' ')} UTC`;
};
export const idOf = (service: string) => createHash('sha256').update(service).digest('hex');
export const imageIdOf = (ref: string) =>
  `sha256:${createHash('sha256').update(ref).digest('hex')}`;
export const TAG = 'a'.repeat(40);
export const OTHER_TAG = 'b'.repeat(40);
export const UUID = '3f0c2a9e-5b1d-4c7e-9a8f-0123456789ab';

export interface Box {
  service: string;
  status: string;
  health: string;
  restarts: number;
  exit: number;
  started: string;
  finished: string;
  oom: boolean;
  image: string;
  oneoff?: boolean;
  script?: boolean;
  id?: string;
}

export interface World {
  target: 'test' | 'production';
  tag: string;
  pointer: 'plain' | 'link';
  containers: Box[];
  images: Record<string, string>;
  stats: Record<string, number>;
  events: string[];
  redis: Record<string, string>;
  backups: string[];
  service: Record<string, string>;
  timer: string;
  journal: string[];
  df: number;
  dfFor: Record<string, number>;
  logs: Record<string, { out?: string[]; err?: string[]; hang?: boolean }>;
  deploying: boolean;
  backingUp: boolean;
  settings: string[];
  modes: Record<string, string>;
}

export const line = (ago: number, text: string) => `${iso(ago)} ${text}`;
export const pino = (ago: number, fields: Record<string, unknown>) =>
  line(ago, JSON.stringify({ level: 30, time: Date.now() - ago, pid: 1, ...fields }));

export function world(target: 'test' | 'production' = 'test'): World {
  const images: Record<string, string> = {};
  const box = (service: string, image: string, extra: Partial<Box> = {}): Box => {
    images[image] = imageIdOf(image);
    return {
      service,
      status: 'running',
      health: 'healthy',
      restarts: 0,
      exit: 0,
      started: iso(3 * 24 * HOUR),
      finished: '0001-01-01T00:00:00Z',
      oom: false,
      image,
      ...extra,
    };
  };
  const release = (service: string) => `wedding-planner-${service}:${TAG}`;
  const containers = [
    box('postgres', 'postgres:16.16-alpine'),
    box('redis', 'redis:7.4.12-alpine'),
    box('migrate', release('migrate'), {
      status: 'exited',
      health: '',
      finished: iso(3 * 24 * HOUR),
    }),
    box('api', release('api')),
    box('worker', release('worker')),
    box('web', release('web')),
    box('caddy', 'caddy:2.10.2-alpine'),
  ];
  if (target === 'test') containers.push(box('mailpit', 'axllent/mailpit:v1.35.1', { health: '' }));
  const stamp = stampOf(2 * HOUR);
  const finished = Date.now() - 2 * HOUR;
  return {
    target,
    tag: TAG,
    pointer: 'plain',
    containers,
    images,
    stats: Object.fromEntries(containers.map((c) => [c.service, 10])),
    events: [],
    redis: {
      'ZSCORE wp:cron:repeat tick': String(Date.now() + 5 * 60_000),
      'ZCARD wp:cron:delayed': '1',
      'ZRANGE wp:cron:delayed 0 0 WITHSCORES': `repeat:tick:1\\n${(Date.now() + 5 * 60_000) * 4096}`,
      'INFO memory': '# Memory\\r\\nused_memory:1048576\\r\\nmaxmemory:33554432\\r\\n',
    },
    backups: [`db-${stamp}.dump.enc`, `journal-${stamp}.jsonl`, `files-${stamp}.list.enc`],
    service: {
      LoadState: 'loaded',
      ActiveState: 'inactive',
      Result: 'success',
      ExecMainStatus: '0',
      ExecMainExitTimestamp: systemdTime(finished),
      InvocationID: '0123456789abcdef0123456789abcdef',
    },
    timer: `NextElapseUSecRealtime=${systemdTime(finished + 24 * HOUR)}`,
    journal: ['Uploaded the dump and the journal off-site'],
    df: 40,
    dfFor: {},
    logs: {
      api: { out: [pino(60_000, { reqId: UUID, msg: 'request completed' })] },
      worker: { out: [pino(60_000, { msg: 'Worker ready' })] },
      web: { out: [line(60_000, 'Ready in 300ms')] },
      postgres: {
        err: [line(60_000, '2027-01-01 10:00:00.000 UTC [1] LOG:  database system is ready')],
      },
      redis: { out: [line(60_000, '1:M 01 Jan 2027 10:00:00.000 * Ready to accept connections')] },
      caddy: { err: [line(60_000, '{"level":"info","msg":"serving"}')] },
    },
    deploying: false,
    backingUp: false,
    settings: [],
    modes: {},
  };
}

const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

async function where(tool: string) {
  const { stdout } = await exec('bash', ['-c', `command -v ${tool}`]);
  return stdout.trim();
}

export async function sandbox(w: World) {
  const root = await mkdtemp(join(tmpdir(), 'wp-status-'));
  dirs.push(root);
  const [bin, sys, fake, recorded, state, backups, work] = [
    'bin',
    'sys',
    'fake',
    'calls',
    'releases',
    'backups',
    'work',
  ].map((name) => join(root, name)) as [string, string, string, string, string, string, string];
  for (const dir of [bin, sys, fake, recorded, state, backups, work]) await mkdir(dir);
  for (const tool of SYSTEM_TOOLS) await symlink(await where(tool), join(sys, tool));
  for (const [name, body] of Object.entries(FAKES)) {
    await writeFile(join(bin, name), body, { mode: 0o755 });
  }
  const put = (name: string, text: string) => writeFile(join(fake, name), text);

  const envFile = join(root, 'env');
  await writeFile(
    envFile,
    [
      ...(w.target === 'test' ? ['COMPOSE_EXTRA_FILE=docker-compose.test.yml'] : []),
      'COMPOSE_PROJECT_NAME=zz-secret-project',
      `RELEASE_DIR=${state}`,
      `BACKUP_DIR="${backups}"`,
      'POSTGRES_PASSWORD=zz-secret-password',
      'BACKUP_S3_SECRET_ACCESS_KEY=sk_live_zz-secret',
      ...w.settings,
    ].join('\n') + '\n',
  );
  if (w.pointer === 'plain') {
    await writeFile(join(state, 'current'), `${w.tag}\n`);
  } else {
    await mkdir(join(state, '.pair-a'));
    await writeFile(join(state, '.pair-a', 'current'), `${w.tag}\n`);
    await symlink('.pair-a', join(state, 'active'));
    await symlink('active/current', join(state, 'current'));
  }
  for (const name of w.backups) await writeFile(join(backups, name), 'zz-secret-backup-data\n');

  const boxes = w.containers.map((c, index) => ({
    ...c,
    id: c.id ?? idOf(`${c.service}${index}`),
  }));
  await put('ps', boxes.map((c) => c.id).join('\n') + '\n');
  await put(
    'inspect',
    boxes
      .map((c) =>
        [
          c.id,
          c.service,
          c.oneoff ? 'yes' : '',
          c.script ? 'yes' : '',
          c.status,
          c.health,
          c.restarts,
          c.exit,
          c.started,
          c.finished,
          c.oom,
          c.image,
          imageIdOf(c.image),
        ].join('|'),
      )
      .join('\n') + '\n',
  );
  for (const c of boxes) await put(`id-${c.id}`, c.service);
  await put(
    'images',
    Object.entries(w.images)
      .map(([ref, id]) => `${ref} ${id}\n`)
      .join(''),
  );
  await put(
    'stats',
    boxes
      .filter((c) => c.status === 'running')
      .map((c) => `${c.id} ${w.stats[c.service] ?? 10}.25%\n`)
      .join(''),
  );
  await put('events', w.events.map((service) => `${service}\n`).join(''));
  await put('root', `${root}/docker-data\n`);
  await mkdir(join(root, 'docker-data'));
  await put(
    'redis',
    Object.entries(w.redis)
      .map(([command, answer]) => `${command}\t${answer}\n`)
      .join(''),
  );
  await put(
    'service',
    Object.entries(w.service)
      .map(([key, value]) => `${key}=${value}\n`)
      .join(''),
  );
  await put('timer', `${w.timer}\n`);
  await put('journal', w.journal.map((text) => `${text}\n`).join(''));
  await put('df', String(w.df));
  for (const [name, used] of Object.entries(w.dfFor)) await put(`df-${name}`, String(used));
  for (const [service, log] of Object.entries(w.logs)) {
    if (log.out) await put(`logs-${service}.out`, log.out.map((text) => `${text}\n`).join(''));
    if (log.err) await put(`logs-${service}.err`, log.err.map((text) => `${text}\n`).join(''));
    if (log.hang) await put(`logs-${service}.hang`, '');
  }
  if (w.deploying) await put('deploying', '');
  if (w.backingUp) await put('backing-up', '');
  for (const [tool, mode] of Object.entries(w.modes)) {
    if (mode === 'missing') await rm(join(bin, tool));
    else await put(`${tool}.mode`, mode);
  }

  const run = async (env: Record<string, string> = {}) => {
    const started = Date.now();
    const options = {
      cwd: work,
      env: {
        PATH: `${bin}:${sys}`,
        ENV_FILE: envFile,
        FAKE: fake,
        CALLS: recorded,
        HOME: work,
        ...env,
      },
      timeout: 120_000,
    };
    try {
      const { stdout, stderr } = await exec(SCRIPT, [], options);
      return { code: 0, stdout, stderr, seconds: (Date.now() - started) / 1000 };
    } catch (error) {
      const { code, stdout, stderr } = error as { code: number; stdout: string; stderr: string };
      return { code, stdout, stderr, seconds: (Date.now() - started) / 1000 };
    }
  };
  const calls = async (tool: string) =>
    (await readFile(join(recorded, tool), 'utf8').catch(() => '')).split('\n').filter(Boolean);
  return { root, envFile, state, backups, work, run, calls };
}

// The host's own memory is read from /proc, so a test host short of memory warns there alone.
export async function hostWarns() {
  const text = await readFile('/proc/meminfo', 'utf8');
  const value = (key: string) => Number(new RegExp(`^${key}:\\s+(\\d+)`, 'm').exec(text)?.[1]);
  const swap = value('SwapTotal');
  return (
    value('MemAvailable') * 10 < value('MemTotal') ||
    (swap > 0 && (swap - value('SwapFree')) * 2 > swap)
  );
}

const HOST = /^(WARN|ok) +(host memory|swap):/;
export const problems = (stdout: string) =>
  stdout.split('\n').filter((text) => /^(WARN|FAIL|\?) /.test(text) && !HOST.test(text));

export async function expectAllWell(result: { code: number; stdout: string }) {
  expect(problems(result.stdout)).toEqual([]);
  expect(result.code).toBe((await hostWarns()) ? 1 : 0);
}

// What the script may ask Docker: reads only, and redis-cli only through exec.
export const READS =
  /^(ps |inspect --format |image inspect --format |events |stats --no-stream |info --format |logs --timestamps |exec -i [0-9a-f]{64} redis-cli$)/;
export const REDIS_READS = /^(LLEN|ZCARD|HGET|PTTL|ZRANGE|ZREVRANGE|LINDEX|ZSCORE|INFO|ECHO) /;

export async function snapshot(...paths: string[]) {
  const seen: string[] = [];
  const walk = async (path: string): Promise<void> => {
    const info = await stat(path);
    if (info.isDirectory()) {
      seen.push(`${path}/ ${info.mtimeMs}`);
      for (const name of (await readdir(path)).sort()) {
        if (name === 'node_modules' || name === '.git') continue;
        await walk(join(path, name));
      }
    } else {
      const hash = createHash('sha256')
        .update(await readFile(path))
        .digest('hex');
      seen.push(`${path} ${info.mtimeMs} ${info.mode} ${hash}`);
    }
  };
  for (const path of paths) await walk(path);
  return seen;
}

export const bashIsModern = async () => {
  try {
    await exec('bash', ['-c', '[ "${BASH_VERSINFO[0]}" -ge 5 ]']);
    return true;
  } catch {
    return false;
  }
};
