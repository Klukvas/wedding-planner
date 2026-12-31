/** The backup, restore and rollback scripts against a stand-in for Docker that records what it was asked. */
import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  symlink,
  truncate,
  utimes,
  writeFile,
} from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { fromRoot } from '@wp/config/paths';
import { afterEach, describe, expect, it } from 'vitest';
import { Codec, digest, MAX_JOURNAL_BYTES, unfinished } from '../../src/modules/backup/format.js';
import { RULES } from './script-fixtures.js';

// Decode the exact binary protocol. Wrong framing, list order and archive facts must fail
// even when Docker was called with the expected command name.
const WORKER = String.raw`
import hashlib, json, os, pathlib, sys
args = sys.argv[1:]
args = args[next(i for i, v in enumerate(args) if v.endswith('files.cli.js')) + 1:]
command, *args = args
root = pathlib.Path(__file__).parent
stream = sys.stdin.buffer
def frame():
    length = int(stream.readline())
    data = stream.read(length)
    assert len(data) == length
    return data
key = frame()
if key: assert key == (root / 'key').read_bytes()
if command == 'probe' and args[0] == '--export':
    assert not key
    if args == ['--export', '--backup']: assert not frame()
    else: assert args == ['--export']
    exported = frame()
    if os.getenv('LIVE_JOURNAL'): assert exported == (os.environ['LIVE_JOURNAL'] + '\n').encode()
elif command == 'check' and args[0] == '--journals':
    args.remove('--journals')
    allow = '--allow-missing-files' in args
    if allow: args.remove('--allow-missing-files')
    dump = args[1:3] if args[0] == '--dump' else None
    if dump: args = args[3:]
    joined = {}
    for i, stamp in enumerate(args):
        if stamp.startswith(('-', '?')):
            journal = frame()
            if stamp.startswith('-') and not set(journal.splitlines()).issuperset(joined): sys.exit(23)
        else:
            key = frame()
            if key: assert key == (root / 'key').read_bytes()
            listed, journal = json.loads(frame()), frame()
            if listed[0] != stamp or listed[3:] != [str(len(journal)), hashlib.sha256(journal).hexdigest()]: sys.exit(23)
            if i == 0 and dump:
                if listed[1:3] != dump: sys.exit(23)
                lacking = False
                if os.getenv('MISSING_COPY') and not allow:
                    print('{"missing":1}', file=sys.stderr)
                    print('Missing Local copy ' + 'a' * 32 + ' in 20260101', file=sys.stderr)
                    lacking = True
                if os.getenv('ABSENT_FILE') and not allow:
                    print('Absent from live storage: ' + os.environ['ABSENT_FILE'], file=sys.stderr)
                    lacking = True
                if lacking: sys.exit(20)
        joined.update(dict.fromkeys(journal.splitlines()))
    print(json.dumps({'joined': len(args)}, separators=(',', ':')), file=sys.stderr)
    if os.getenv('REPLACE'): pathlib.Path(os.environ['REPLACE']).write_text('replacement')
    for line in joined: sys.stdout.buffer.write(line + b'\n')
elif command == 'check' and args == ['--live', '--snapshot']:
    sys.stdout.buffer.write(frame() + frame() + frame())
elif command == 'check' and args[0] == '--covered':
    newest = set(frame().splitlines())
    for _ in range(int(args[1])):
        print('covered' if set(frame().splitlines()) <= newest else 'uncovered')
elif command == 'verify-replay':
    assert not key and not args
    assert frame() == (root / 'replayed').read_bytes()
    if os.getenv('MISMATCH'): sys.exit(23)
elif command == 'prune':
    assert not key and len(args) == int(args[0]) + 1
    for name in args[1:]:
        assert frame() == ((root / 'key').read_bytes() if name.endswith('.enc') else b'')
        data = frame()
        assert data == (root / 'backups' / ('files-' + name)).read_bytes()
        if data == b'damaged': sys.exit(23)
elif command == 'copy':
    lists = [frame() for _ in range(int(args[2]))]
    if '--second' in args: assert lists.pop(0) == b'progress'
    if os.getenv('EXPECT_PROGRESS'): assert b'progress' in lists
    if os.getenv('DROP_SETTING'):
        settings = root / 'env'
        settings.write_text(settings.read_text().replace('BACKUP_KEY_FILE=', 'OLD_KEY='))
    sys.stdout.buffer.write(b'progress')
    if b'damaged' in lists: sys.exit(24)
    if os.getenv('COPY_CODE') == '28': print('Missing live file, kept its earlier copy: studios/s/logo/a.png', file=sys.stderr)
    if os.getenv('COPY_CODE'): sys.exit(int(os.environ['COPY_CODE']))
elif command == 'finish':
    assert frame() == b'progress'
    # A set that names absent files is still written after a failed dump read.
    assert stream.read() == b'table\n' or os.getenv('FINISH_CODE')
    assert args[1] == str((root / 'backups' / ('db-' + args[0] + '.dump' + ('.enc' if key else ''))).stat().st_size)
    if int(args[3]) > ${MAX_JOURNAL_BYTES}: sys.exit(25)
    print(json.dumps(args[:5]))
    if os.getenv('FINISH_CODE'):
        print('Absent from live storage: weddings/w/site/p/1600.avif', file=sys.stderr)
        print('Absent from live storage: ' + str(root), file=sys.stderr)
        print('And 3 more', file=sys.stderr)
        sys.exit(int(os.environ['FINISH_CODE']))
else:
    try: facts = json.loads(frame())
    except ValueError: sys.exit(23)
    if '--rehearsal' not in args:
        (root / 'backups/files/restore.log').write_text('intent')
assert not stream.read()
`;

const DOCKER = `#!/usr/bin/env bash
echo "tag=\${IMAGE_TAG:-unset} $*" >>"$DOCKER_LOG"
state=$(dirname "$DOCKER_LOG")
override=
if [[ "$*" == *files.cli.js* ]]; then
  if [[ "$*" == *" -e BACKUP_S3_BUCKET "* && -n "$SCAN_ARGS" ]]; then
    [ -n "$BACKUP_S3_ACCESS_KEY_ID" ] && [ -n "$BACKUP_S3_SECRET_ACCESS_KEY" ] || exit 91
  fi
  override=override
elif [[ "$*" == *'journal.cli.js import'* ]]; then
  override=replay-override
fi
if [ -n "$override" ]; then
  for arg in "$@"; do
    if [[ $arg == */tmp.* && -f $arg ]]; then cat "$arg" >>"$state/$override"; fi
  done
fi
if [[ "$*" == *" -e DATABASE_URL "* ]]; then
  [[ $DATABASE_URL == postgresql://wedding:*@postgres:5432/wedding_restore_* ||
    $DATABASE_URL == postgresql://wedding:*@postgres:5432/drill ]] || exit 90
fi
if [ -n "\${SCAN_ARGS:-}" ]; then
  cat /proc/$$/cmdline >>"$DOCKER_LOG.args"
  if [[ "$*" == *" -e DATABASE_URL "* ]]; then echo "$DATABASE_URL" >&2; fi
  if [[ "$*" == *"amazon/aws-cli"* ]]; then
    [ -n "$AWS_SECRET_ACCESS_KEY" ] && [ -n "$AWS_ACCESS_KEY_ID" ] || exit 91
    echo "$AWS_SECRET_ACCESS_KEY $AWS_ACCESS_KEY_ID" >&2
  fi
fi
# A replay returning 75 has consumed the journal. Other injected failures precede the step.
if [ -n "\${FAIL_AT:-}" ] && [[ "$*" == *$FAIL_AT* ]] && [ ! -e "$state/failed" ]; then
  touch "$state/failed"
  if [[ "$*" == *'journal.cli.js import'* && "$FAIL_CODE" = 75 ]]; then
    cat >"$state/replayed"
  else
    cat >/dev/null
  fi
  exit "\${FAIL_CODE:-1}"
fi
# A step that never ends by itself. The writer of the run outlives its client until removed by label.
if [ -n "\${HANG_AT:-}" ] && [[ "$*" == *$HANG_AT* ]] && [ ! -e "$state/hung" ]; then
  touch "$state/hung"
  if [ -f "$state/backups/.restore-run" ]; then cp "$state/backups/.restore-run" "$state/survivor"; fi
  if [ -n "\${KILL_AT:-}" ] && [[ "$*" == *$KILL_AT* ]]; then
    (sleep 0.2; kill -INT -- "-$(cat "$state/pid")") &
  fi
  exec sleep 20
fi
if [ -n "\${SLOW_AT:-}" ] && [[ "$*" == *$SLOW_AT* ]]; then sleep 1.5; fi
[ -z "\${SERVER_DIES:-}" ] || [ ! -e "$state/failed" ] || [[ "$*" != *psql* ]] || exit 2
# As on a host that refuses Caddy's network setting: the throwaway container and every start fail.
if [ -n "\${REFUSE:-}" ] && [[ "$*" == *' --sysctl '* || "$*" == *' up '* ]]; then
  echo 'docker: Error response from daemon: open /proc/sys/net/ipv4/tcp_rmem: no such file or directory' >&2
  exit 125
fi
# What the live database name holds, and whether the application runs.
case "$*" in
  *'RENAME TO "wedding_replaced_'*) echo new >"$state/live"; touch "$state/replaced"; rm "$state/temporary" ;;
  *'ALTER DATABASE "wedding_replaced_'*)
    [ -z "$FAIL_REVERSE" ] || exit 1
    echo old >"$state/live"; rm "$state/replaced"; touch "$state/temporary" ;;
  *'CREATE DATABASE "wedding_restore_'*) touch "$state/temporary" ;;
  *'DROP DATABASE'*'"wedding_restore_'*) rm -f "$state/temporary" ;;
  *'DROP DATABASE'*'"wedding_replaced_'*) rm -f "$state/replaced" ;;
  *' stop web api worker') echo down >"$state/app" ;;
  *' up -d --wait'*) echo up >"$state/app" ;;
esac
case "$*" in
  'image inspect '*) [[ " $IMAGES " == *" \${3##*:} "* ]] ;;
  'run --rm --entrypoint test '*) [[ " \${KNOWS_HELD:-} " == *" \${5##*:} "* ]] ;;
  *"datname = 'wedding_replaced_"*) [ ! -e "$state/replaced" ] || echo 1 ;;
  *' config --format json caddy')
    printf '%s\\n' '{' '  "services": {' '    "caddy": {' '      "sysctls": {' \\
      '        "net.ipv4.tcp_rmem": "4096 65536 262144"' '      }' '    }' '  }' '}' ;;
  *_prisma_migrations*) echo t ;;
  *'SELECT to_regclass('*DeletionRequest*) echo "\${TABLE_ABSENT:-f}" ;;
  *'SELECT NOT EXISTS ('*DeletionRequest*) echo "\${TABLE_EMPTY:-f}" ;;
  *' df -Pk '*) printf 'Filesystem\\nx 1 1 %s 1%% /data\\n' "\${DB_FREE_KB:-99999999}" ;;
  *'psql'*) [ -z "\${QUERY_FAILS:-}" ] && echo "\${HELD_ROWS:-0}" ;;
  *'pg_dump'*) [ -z "\${DUMP_FAILS:-}" ] && echo 'PGDMP secret-row' ;;
  *'pg_restore --data-only --table=StoredFile -f -'*) cat >/dev/null; echo table ;;
  *'files.cli.js capabilities') [ "$OLD_WORKER" != "$IMAGE_TAG" ] || exit 1; echo 1 ;;
  *'files.cli.js capabilities --journal-limit') [ "$NO_LIMIT" != "$IMAGE_TAG" ] || exit 1; echo ${MAX_JOURNAL_BYTES} ;;
  *'files.cli.js capabilities --restore --probe --replay --snapshot')
    [ "$OLD_WORKER" != "$IMAGE_TAG" ] || exit 1
    if [ "$NO_LIMIT" = "$IMAGE_TAG" ]; then echo 1
    elif [ "$NO_PROBE" = "$IMAGE_TAG" ]; then echo 1 ${MAX_JOURNAL_BYTES}
    elif [ "$NO_REPLAY" = "$IMAGE_TAG" ]; then echo 1 ${MAX_JOURNAL_BYTES} probe
    elif [ "$NO_SNAPSHOT" = "$IMAGE_TAG" ]; then echo 1 ${MAX_JOURNAL_BYTES} probe replay
    else echo 1 ${MAX_JOURNAL_BYTES} probe replay snapshot; fi ;;
  *'files.cli.js probe '*)
    if [[ "$PROBE_STORAGE" ]]; then
      export TSX_TSCONFIG_PATH=apps/api/tsconfig.json NODE_ENV=test WP_SKIP_DOTENV=1
      export STORAGE_DIR="$state/storage"
      while [[ $1 != probe ]]; do shift; done
      exec node --import tsx apps/api/src/modules/backup/files.cli.ts "$@"
    elif [[ "$*" == *'probe --export'* ]]; then
      python3 "$state/worker.py" "$@" || exit $?
    fi ;;
  *'files.cli.js expire') [[ "$DATABASE_URL" == */wedding_restore_* ]] ;;
  *'files.cli.js recover') rm -f "$state/backups/files/restore.log" ;;
  *'files.cli.js '*)
    if [ -n "$SCAN_ARGS" ]; then echo "$BACKUP_S3_SECRET_ACCESS_KEY $BACKUP_S3_ACCESS_KEY_ID" >&2; fi
    if [[ "$REAL_JOURNALS" && "$*" == *'files.cli.js check '* ]] ||
       [[ "$REAL_PRUNE" && "$*" == *'files.cli.js prune '* ]]; then
      while [[ $1 != check && $1 != prune ]]; do shift; done
      export TSX_TSCONFIG_PATH=apps/api/tsconfig.json
      exec node --import tsx apps/api/src/modules/backup/files.cli.ts "$@"
    fi
    python3 "$state/worker.py" "$@" || exit $?
    ;;
  # The running containers of the application. APP_STATE="worker starting" holds for look APP_LOOK
  # (the first by default) only, and CHECK_HANGS names the look whose question is never answered.
  *' ps -q web api worker')
    rm -f "$state/health"
    echo >>"$state/looks"
    if [ -n "\${APP_STATE:-}" ] && [ "$(wc -l <"$state/looks")" = "\${APP_LOOK:-1}" ]; then echo "$APP_STATE" >"$state/health"; fi
    for service in web api worker; do
      grep -qx "$service missing" "$state/health" 2>/dev/null || echo "$service-id"
    done ;;
  'inspect --format '*)
    if [ "$(wc -l <"$state/looks")" = "\${CHECK_HANGS:-}" ]; then exec sleep 20; fi
    for id in "\${@:4}"; do
      service=\${id%-id}
      health=$(sed -n "s/^$service //p" "$state/health" 2>/dev/null)
      # A container that ended between the two questions.
      if [ "$health" = exited ]; then echo "$service exited unhealthy"; else echo "$service running \${health:-healthy}"; fi
    done ;;
  'ps -aq '*)
    if [ -n "\${PS_HANGS:-}" ] && [ -f "$state/hung" ]; then exec sleep 20; fi
    if [[ -f "$state/failed" && "$STOP_FAILURE" ]]; then
      if [[ $STOP_FAILURE == always || ! -f "$state/retried" ]]; then touch "$state/retried"; exit 1; fi
    fi
    if [ -f "$state/survivor" ] && [[ "$*" == *"$(cat "$state/survivor")"* ]]; then echo writer; fi ;;
  'rm -f writer') rm "$state/survivor" ;;
  *'journal.cli.js import'*) cat >"$state/replayed" ;;
  *'privacy/replay.cli.js'*) cat >"$state/replayed" ;;
  *'pg_restore'*) cat >/dev/null ;;
  *'journal.cli.js export'*)
    if [ -n "$JOURNAL_BYTES" ]; then head -c "$JOURNAL_BYTES" /dev/zero; exit 0; fi
    if [ -n "$LIVE_JOURNAL" ]; then echo "$LIVE_JOURNAL"; exit 0; fi
    # 1 for every release, or the tags of the releases that cannot sync.
    case " \${NOT_SYNCED:-} " in
      '  ') ;;
      *' 1 '* | *" $IMAGE_TAG "*) echo 'Not synced: Error' >&2 ;;
    esac
    echo "{\\"by\\":\\"$IMAGE_TAG\\"}" ;;
  *'reconcile.cli.js'*) [ -z "\${RECONCILE_FAILS:-}" ] ;;
  *get-object-lock-configuration*)
    echo '{"ObjectLockConfiguration":{"ObjectLockEnabled":"Enabled","Rule":{"DefaultRetention":{"Mode":"COMPLIANCE","Days":27}}}}' ;;
  *get-bucket-lifecycle-configuration*) echo '${RULES}' ;;
esac
status=$?
# Interrupted while this step runs: Ctrl+C reaches the whole process group, kill the script only.
if [ -n "\${KILL_AT:-}" ] && [[ "$*" == *$KILL_AT* ]] && [ ! -e "$state/signalled" ]; then
  touch "$state/signalled"
  script=$(cat "$state/pid")
  if [ "$KILL_WITH" = INT ]; then kill -INT -- "-$script"; else kill -"$KILL_WITH" "$script"; fi
  sleep 0.1
fi
exit $status
`;

const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

async function sandbox(settings: string[] = [], release: string | null = 'r2') {
  const root = await mkdtemp(join(tmpdir(), 'wp-scripts-'));
  dirs.push(root);
  const [bin, state, backups] = ['bin', 'releases', 'backups'].map((name) => join(root, name));
  for (const dir of [bin!, state!, backups!]) await mkdir(dir);
  await writeFile(join(bin!, 'chown'), '#!/bin/bash\n[ "$1" = 1000 ]\n', { mode: 0o755 });
  await writeFile(join(root, 'worker.py'), WORKER);
  await writeFile(join(bin!, 'docker'), DOCKER);
  await chmod(join(bin!, 'docker'), 0o755);
  if (release) await writeFile(join(state!, 'current'), `${release}\n`);
  await writeFile(join(root, 'key'), 'a passphrase\n');
  const envFile = join(root, 'env');
  await writeFile(
    envFile,
    [
      'COMPOSE_EXTRA_FILE=docker-compose.test.yml',
      `RELEASE_DIR=${state}`,
      `BACKUP_DIR=${backups}`,
      'POSTGRES_PASSWORD=pw',
      ...settings,
    ]
      .join('\n')
      .replaceAll('$ROOT', root),
  );
  const log = join(root, 'docker.log');
  await writeFile(log, '');
  // Exercise the same uid for the permission probe and the scripts even in a root CI container.
  let identity: { uid?: number; gid?: number } = {};
  const denyRead = async (path: string, directory = false) => {
    if (process.getuid!() === 0) {
      identity = { uid: 65534, gid: 65534 };
      await promisify(execFile)('chown', ['-R', '65534:65534', root]);
    }
    await chmod(path, directory ? 0o100 : 0);
    const exec = promisify(execFile);
    expect((await exec('id', ['-u'], identity)).stdout.trim()).not.toBe('0');
    await expect(exec(directory ? 'ls' : 'cat', [path], identity)).rejects.toMatchObject({
      code: directory ? 2 : 1,
      stderr: expect.stringContaining('Permission denied'),
    });
  };
  const run = async (script: string, args: string[] = [], env: Record<string, string> = {}) => {
    try {
      // A process group of its own, so that a test can signal it as a terminal would.
      const command = [
        '-w',
        'bash',
        '-c',
        'echo $$ >"$0"; exec bash -x "$@" </dev/null',
        join(root, 'pid'),
      ];
      const { stdout, stderr } = await promisify(execFile)(
        'setsid',
        [...command, fromRoot(script), ...args],
        {
          ...identity,
          env: {
            PATH: `${bin}:${process.env.PATH}`,
            ENV_FILE: envFile,
            DOCKER_LOG: log,
            IMAGES: 'r1 r2',
            ...env,
          },
        },
      );
      return { ok: true, output: stdout + stderr };
    } catch (error) {
      const { stdout, stderr } = error as { stdout: string; stderr: string };
      return { ok: false, output: stdout + stderr };
    }
  };
  const calls = async () => (await readFile(log, 'utf8')).split('\n').filter(Boolean);
  const read = (name: string) =>
    readFile(join(root, name), 'utf8').then(
      (text) => text.trim() || 'present',
      () => null,
    );
  const world = async () => ({
    live: (await read('live')) ?? 'old',
    app: (await read('app')) ?? 'up',
    temporary: (await read('temporary')) !== null,
    replaced: (await read('replaced')) !== null,
  });
  return { root, backups: backups!, denyRead, run, calls, world, list: () => readdir(backups!) };
}

// Emit a valid prefix before signalling an I/O error, optionally only on the streaming read.
async function failRead(root: string) {
  await writeFile(
    join(root, 'bin/cat'),
    `#!/bin/bash
if [[ $1 == "$PARTIAL" && ( -z $STREAM_ONLY || -p /dev/stdout ) ]]; then
  head -c 1 "$1"
  exit 1
fi
exec /bin/cat "$@"
`,
    { mode: 0o755 },
  );
}

// Even root can see a partial directory listing followed by an I/O error.
async function failListing(root: string) {
  await writeFile(
    join(root, 'bin/find'),
    `#!/bin/bash
if [[ $2 == "$FAIL_LISTING" ]] && { [[ -z $LATE ]] || grep -Fq "$LATE" "$DOCKER_LOG"; }; then
  printf '%s\\0' "$2/db-x.dump.partial"
  echo "$2" >&2
  exit 1
fi
exec /usr/bin/find "$@"
`,
    { mode: 0o755 },
  );
}

const ROLLBACK = 'scripts/deploy/rollback.sh';
const composeCalls = (calls: string[]) => calls.filter((line) => line.includes(' compose '));
const BACKUP = 'scripts/backup/backup.sh';
/** The @form matcher of deploy/Caddyfile. */
const PAGE_FORM = /^(?:application\/x-www-form-urlencoded|multipart\/form-data)\s*(?:;|$)/i;
const RESTORE = 'scripts/backup/restore.sh';
const REPLAY = 'apps/api/dist/modules/privacy/replay.cli.js';

describe('payment smoke checks', { timeout: 15_000 }, () => {
  async function smoke(driver: string, salesEnabled: boolean, prices: number[], webhook: number) {
    const box = await sandbox([`PAYMENTS_DRIVER=${driver}`]);
    const seen: string[] = [];
    const server = createServer((request, response) => {
      const path = request.url!;
      // Like the stack: the API's own policy on /api, the pages' policy elsewhere.
      response.setHeader(
        'Content-Security-Policy',
        path.startsWith('/api/') ? "default-src 'none'" : "default-src 'self'",
      );
      if (path === '/api/v1/billing/prices') {
        response.end(
          JSON.stringify({
            salesEnabled,
            currencies: [],
            plans: [
              { key: 'couple_full', prices: [] },
              { key: 'studio_start', prices },
            ],
          }),
        );
        return;
      }
      if (path.startsWith('/api/v1/billing/webhooks/')) {
        seen.push(`${request.method} ${path.split('/').pop()}`);
        response.statusCode = webhook;
        response.end('{"error":{"code":"unauthenticated"}}');
        return;
      }
      // A body over the API's limit is refused.
      if (request.method === 'POST' && path === '/api/v1/health') {
        request.resume();
        response.statusCode = 413;
        response.end('{"error":{"code":"payload_too_large"}}');
        return;
      }
      // As Caddy answers a page: a form goes back to it, any other body is refused.
      if (request.method === 'POST' && path === '/en') {
        response.statusCode = PAGE_FORM.test(request.headers['content-type'] ?? '') ? 303 : 405;
      }
      if (path === '/app') response.statusCode = 307;
      if (path === '/api/v1/auth/me') response.statusCode = 401;
      response.end('{"status":"ok"}');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const { port } = server.address() as AddressInfo;
      const result = await box.run('scripts/smoke/smoke.sh', [`http://127.0.0.1:${port}`]);
      return { ok: result.ok, seen };
    } finally {
      server.close();
    }
  }

  it.each(['fake', 'creem'])('still sends an unsigned webhook to %s', async (driver) => {
    expect(await smoke(driver, true, [1], 401)).toEqual({ ok: true, seen: [`POST ${driver}`] });
  });

  it('requires sales off, no prices on any plan and two closed webhooks', async () => {
    expect(await smoke('off', false, [], 404)).toEqual({
      ok: true,
      seen: ['POST fake', 'POST creem'],
    });
    expect((await smoke('off', true, [], 404)).ok).toBe(false);
    expect((await smoke('off', false, [1], 404)).ok).toBe(false);
    expect((await smoke('off', false, [], 401)).ok).toBe(false);
  });
});

describe('backup and restore', { timeout: 15_000 }, () => {
  const offsite = [
    'BACKUP_KEY_FILE=$ROOT/key',
    'BACKUP_S3_BUCKET=copies',
    'BACKUP_PING_URL=https://monitor.example/job',
  ];
  async function monitored() {
    const box = await sandbox(offsite);
    await writeFile(
      join(box.root, 'bin/curl'),
      '#!/bin/bash\ncat >>"$(dirname "$DOCKER_LOG")/pings"\n',
      { mode: 0o755 },
    );
    return box;
  }

  it.each(['get-object-lock-configuration', 'get-bucket-lifecycle-configuration'])(
    'warns and expires old local copies when %s fails',
    async (step) => {
      const box = await monitored();
      const old = 'before-restore-20000101T000000Z.dump';
      await writeFile(join(box.backups, old), 'saved');
      const result = await box.run(BACKUP, [], { FAIL_AT: step });
      expect(result.ok, result.output).toBe(true);
      expect(result.output).toContain('could not be read');
      expect((await box.calls()).join(' ')).toContain('files.cli.js prune');
      const files = await box.list();
      expect(files).not.toContain(old);
      expect(files).toContainEqual(expect.stringMatching(/^files-.*\.list\.enc$/));
      expect(await readFile(join(box.root, 'pings'), 'utf8')).toContain('/fail"');
    },
  );

  it.each(['files.cli.js copy', 'journal.cli.js export', 'list-object-versions'])(
    'keeps every expired file after a failed S3 read at %s',
    async (step) => {
      const box = await monitored();
      const old = 'before-restore-20000101T000000Z.dump';
      await writeFile(join(box.backups, old), 'saved');
      const result = await box.run(BACKUP, [], {
        STORAGE_DRIVER: 's3',
        FAIL_AT: step,
        FAIL_CODE: '20',
      });
      expect(result.ok).toBe(step === 'list-object-versions');
      expect(result.output).toContain('No backups were pruned');
      expect((await box.calls()).join(' ')).not.toContain('files.cli.js prune');
      expect(await box.list()).toContain(old);
      expect(await readFile(join(box.root, 'pings'), 'utf8')).toContain('/fail"');
    },
  );

  it.each([
    ['files.cli.js recover', '20'],
    ['files.cli.js recover', '22'],
  ])(
    'preserves host backups on %s exit %s even when journal export succeeds',
    async (step, code) => {
      const box = await monitored();
      const old = [
        'db-20000101T000000Z.dump.enc',
        'journal-20000101T000000Z.jsonl',
        'files-20000101T000000Z.unfinished.enc',
        'before-restore-20000101T000000Z.dump',
      ];
      for (const name of old) await writeFile(join(box.backups, name), 'keep');
      const result = await box.run(BACKUP, [], {
        STORAGE_DRIVER: 's3',
        FAIL_AT: step,
        FAIL_CODE: code,
      });
      expect(result.ok).toBe(false);
      expect(result.output).toContain('No backups were pruned');
      expect(await box.list()).toEqual(expect.arrayContaining(old));
      const calls = await box.calls();
      expect(calls.join(' ')).not.toContain('files.cli.js prune');
      expect(calls.filter((line) => line.includes(' s3 cp '))).toEqual([
        expect.stringContaining('.dump.enc'),
        expect.stringContaining('.jsonl'),
      ]);
      expect(await readFile(join(box.root, 'pings'), 'utf8')).toContain('/fail"');
    },
  );

  it.each([
    ['files.cli.js copy', '22'],
    ['--second', '124'],
    ['files.cli.js finish', '137'],
  ])('removes only expired backups after a timeout of %s (exit %s)', async (step, code) => {
    const box = await monitored();
    const newest = ['db-20000102T000000Z.dump.enc', 'journal-20000102T000000Z.jsonl'];
    const old = 'before-restore-20000101T000000Z.dump';
    for (const name of [...newest, old]) await writeFile(join(box.backups, name), 'keep');
    const complete = 'files-20000102T000000Z.list.enc';
    await writeFile(join(box.backups, complete), 'keep');
    const result = await box.run(BACKUP, [], {
      STORAGE_DRIVER: 's3',
      FAIL_AT: step,
      FAIL_CODE: code,
    });
    expect(result.ok).toBe(false);
    expect(await box.list()).toEqual(expect.arrayContaining([...newest, complete]));
    expect(await box.list()).not.toContain(old);
    expect((await box.calls()).join(' ')).toContain('files.cli.js prune');
    expect(await readFile(join(box.root, 'pings'), 'utf8')).toContain('/fail"');
  });

  it.each(['initial', 'publication', 'pruning'])(
    'fails the file step without deleting anything on a partial %s listing',
    async (stage) => {
      const box = await monitored();
      await failListing(box.root);
      const old = ['before-restore-20000101T000000Z.dump', 'files-20000101T000000Z.unfinished'];
      if (stage === 'initial') old.push('db-x.dump.partial', '.restore-run');
      for (const name of old) await writeFile(join(box.backups, name), 'keep');
      const result = await box.run(BACKUP, [], {
        FAIL_LISTING: box.backups,
        LATE:
          stage === 'pruning' ? ' s3 cp ' : stage === 'publication' ? 'files.cli.js finish' : '',
      });
      expect(result.ok).toBe(false);
      expect(result.output).toContain('cannot list the backup directory');
      expect(result.output).not.toContain(box.backups);
      expect(await box.list()).toEqual(expect.arrayContaining(old));
      const calls = (await box.calls()).join(' ');
      expect(calls).not.toContain('files.cli.js prune');
      if (stage === 'initial') expect(calls).not.toMatch(/files.cli.js (recover|copy)/);
      if (stage !== 'pruning') {
        expect((await box.list()).some((name) => name.endsWith('.list.enc'))).toBe(false);
        expect(calls).not.toContain('/backup/files-');
      }
      expect(calls).toContain('/backup/db-');
      expect(calls).toContain('/backup/journal-');
      expect(await readFile(join(box.root, 'pings'), 'utf8')).toContain('/fail"');
    },
  );

  it.each([
    'journal-20000101T000000Z.jsonl',
    'journal-20990101T000000Z.jsonl',
    'files-20000101T000000Z.list.enc',
    'files-20990101T000000Z.list.enc',
    'files-20000101T000000Z.unfinished',
  ])('does not prune through unreadable history (%s)', async (name) => {
    const box = await monitored();
    const old = 'before-restore-20000101T000000Z.dump';
    await writeFile(join(box.backups, old), 'keep');
    const file = join(box.backups, name);
    await writeFile(file, 'blocked');
    await box.denyRead(file);
    const result = await box.run(BACKUP);
    expect(result.output).toContain(name);
    expect(result.output).toMatch(/permissions/i);
    expect(result.output).not.toContain(box.root);
    expect(await box.list()).toEqual(expect.arrayContaining([name, old]));
    expect((await box.calls()).join(' ')).not.toContain('files.cli.js prune');
    expect(await readFile(join(box.root, 'pings'), 'utf8')).toContain('/fail"');
  });

  it.each(['journal-20000101T000000Z.jsonl', 'files-20000101T000000Z.list'])(
    'preserves every generation after a partial read of %s even without a worker',
    async (name) => {
      const box = await monitored();
      const file = join(box.backups, name);
      const old = 'before-restore-20000101T000000Z.dump';
      await writeFile(join(box.backups, old), 'keep');
      await writeFile(file, 'partway');
      await failRead(box.root);
      const result = await box.run(BACKUP, [], { PARTIAL: file, OLD_WORKER: 'r2' });
      expect(result.ok).toBe(false);
      expect(result.output).toContain(name);
      expect(await box.list()).toEqual(expect.arrayContaining([old, name]));
      expect(await readFile(join(box.root, 'pings'), 'utf8')).toContain('/fail"');
    },
  );

  it('preserves old backups when a previously readable list fails during the prune stream', async () => {
    const box = await monitored();
    const name = 'files-20990101T000000Z.list';
    const old = 'before-restore-20000101T000000Z.dump';
    const file = join(box.backups, name);
    await writeFile(file, 'partway');
    await writeFile(join(box.backups, old), 'keep');
    await failRead(box.root);
    const result = await box.run(BACKUP, [], { PARTIAL: file, STREAM_ONLY: '1' });
    expect(result.output).toContain('cannot read ' + name);
    expect(await box.list()).toEqual(expect.arrayContaining([old, name]));
    expect(await readFile(join(box.root, 'pings'), 'utf8')).toContain('/fail"');
  });

  it('names a retained list rejected by the real prune worker', async () => {
    const box = await sandbox();
    const name = 'files-20990101T000000Z.list';
    const old = 'before-restore-20000101T000000Z.dump';
    await writeFile(join(box.backups, name), 'damaged');
    await writeFile(join(box.backups, old), 'keep');
    const result = await box.run(BACKUP, [], {
      REAL_PRUNE: '1',
      BACKUP_FILES_DIR: join(box.backups, 'files'),
      FAIL_AT: 'files.cli.js copy',
      DUMP_FAILS: '1',
    });
    expect(result.ok).toBe(false);
    expect(result.output).toContain('Invalid ' + name);
    expect(result.output).not.toContain(box.root);
    expect(await box.list()).toEqual(expect.arrayContaining([old, name]));
  });

  it('skips damaged earlier lists, warns monitoring and still finishes the new set', async () => {
    const box = await monitored();
    for (const ext of ['list', 'unfinished']) {
      await writeFile(join(box.backups, `files-20990101T000000Z.${ext}.enc`), 'damaged');
    }
    const result = await box.run(BACKUP);
    expect(result.ok, result.output).toBe(true);
    expect(result.output).toContain('Skipped it for reuse');
    expect(result.output).toContain('old local copies could not be removed');
    expect(await readFile(join(box.root, 'pings'), 'utf8')).toContain('/fail"');
    expect((await box.calls()).filter((line) => line.includes(' s3 cp '))).toHaveLength(3);
  });

  it('keeps the validated key setting even if it disappears during the first pass', async () => {
    const box = await monitored();
    const result = await box.run(BACKUP, [], { DROP_SETTING: '1' });
    expect(result.ok, result.output).toBe(true);
    const uploads = (await box.calls()).filter((line) => line.includes(' s3 cp '));
    expect(uploads).toEqual([
      expect.stringContaining('.dump.enc'),
      expect.stringContaining('.jsonl'),
      expect.stringContaining('.list.enc'),
    ]);
    expect((await box.list()).some((name) => name.endsWith('.dump'))).toBe(false);
  });

  it.each(['pg_dump', 'files.cli.js copy', ' s3 cp '])(
    'charges only file steps and still prunes after a slow %s',
    async (step) => {
      const box = await monitored();
      await writeFile(
        join(box.root, 'bin/date'),
        `#!/bin/bash
if [ "$*" = +%s ]; then
  if grep -Fq "$SLOW" "$DOCKER_LOG"; then echo 3000; else echo 1000; fi
else exec /usr/bin/date "$@"; fi
`,
        { mode: 0o755 },
      );
      const result = await box.run(BACKUP, ['--installing', 'r1'], { SLOW: step });
      expect(result.ok, result.output).toBe(step !== 'files.cli.js copy');
      const calls = (await box.calls()).join('\n');
      expect(calls).toContain('files.cli.js prune');
      if (step === 'pg_dump') expect(calls).toMatch(/copy \S+ 3900 \d+ --second/);
      if (step === 'files.cli.js copy') expect(result.output).toContain('Repeat the release');
    },
  );

  it('uses a root worker only for incorrect ownership and still checks recovery as the worker', async () => {
    const box = await sandbox();
    await writeFile(join(box.root, 'bin/stat'), '#!/bin/bash\necho "$OWNER:700"\n', {
      mode: 0o755,
    });
    for (const owner of ['1001', '1000']) {
      const before = (await box.calls()).length;
      const result = await box.run(BACKUP, [], { OWNER: owner });
      expect(result.ok, result.output).toBe(true);
      const calls = (await box.calls()).slice(before);
      const helpers = calls.filter((line) => line.includes('--user 0'));
      expect(helpers).toHaveLength(owner === '1001' ? 1 : 0);
      if (helpers.length)
        expect(helpers[0]).toMatch(/--network none .*worker:r2 .*chown 1000 \/backup\/files/);
      expect(calls.join(' ')).toMatch(/files.cli.js recover .*files.cli.js copy/);
    }
  });

  it('hides the backup path on a failed host output redirection', async () => {
    const box = await sandbox();
    const stamp = '20990101T000000Z.1';
    await mkdir(join(box.backups, 'files-' + stamp + '.unfinished.partial'));
    await writeFile(
      join(box.root, 'bin/date'),
      `#!/bin/bash
if [[ "$*" == *%N* ]]; then echo ${stamp}; else exec /usr/bin/date "$@"; fi
`,
      { mode: 0o755 },
    );
    const result = await box.run(BACKUP);
    expect(result.ok).toBe(false);
    expect(result.output).toContain('file operation failed');
    expect(result.output).not.toContain(box.backups);
  });

  it('documents and resumes a first upgrade that ran out of time with a legacy worker', async () => {
    const box = await sandbox();
    const args = ['--installing', 'r1'];
    const legacy = { OLD_WORKER: 'r2' };
    const first = await box.run(BACKUP, args, { ...legacy, COPY_CODE: '22' });
    expect(first.ok).toBe(false);
    expect(first.output).toContain('Repeat the release');
    expect((await box.run(BACKUP, args, { ...legacy, EXPECT_PROGRESS: '1' })).ok).toBe(true);
    const readme = (await readFile(fromRoot('README.md'), 'utf8')).replace(/\s+/g, ' ');
    expect(readme).toMatch(/повторите выпуск.*готовых копий.*вручную.*5 часов/);
  });

  it.each(['.unfinished', '.list', '.dump', '.jsonl'])(
    'hides paths when renaming %s fails',
    async (ext) => {
      const box = await sandbox();
      await writeFile(
        join(box.root, 'bin/mv'),
        `#!/bin/bash
if [[ "$*" == *"$FAIL_RENAME.partial"* ]]; then echo "$*" >&2; exit 1; fi
exec /usr/bin/mv "$@"
`,
        { mode: 0o755 },
      );
      const result = await box.run(BACKUP, [], { FAIL_RENAME: ext });
      expect(result.ok).toBe(false);
      expect(result.output).toContain('error:');
      expect(result.output).not.toContain(box.backups);
    },
  );

  it.each(['20', '21', '22', '23'])(
    'keeps and uploads the pair, reports /fail and publishes no manifest on file exit %s',
    async (code) => {
      const box = await monitored();
      const result = await box.run(BACKUP, [], { COPY_CODE: code });
      expect(result.ok).toBe(false);
      const names = await box.list();
      expect(names).toContainEqual(expect.stringMatching(/^db-.*\.dump\.enc$/));
      expect(names).toContainEqual(expect.stringMatching(/^journal-.*\.jsonl$/));
      expect(names.join(' ')).not.toMatch(/\.list|\.partial/);
      const uploads = (await box.calls()).filter((line) => line.includes(' s3 cp '));
      expect(uploads).toEqual([
        expect.stringContaining('.dump.enc'),
        expect.stringContaining('.jsonl'),
      ]);
      expect(await readFile(join(box.root, 'pings'), 'utf8')).toContain('/fail"');
      if (code === '22') {
        expect(names).toContainEqual(expect.stringMatching(/\.unfinished\.enc$/));
        const resumed = await box.run(BACKUP, [], { EXPECT_PROGRESS: 'yes' });
        expect(resumed.ok, resumed.output).toBe(true);
      }
    },
  );

  it.each([
    ['COPY_CODE', 'Missing live file, kept its earlier copy: studios/s/logo/a.png', 'were kept'],
    ['FINISH_CODE', 'Absent from live storage: weddings/w/site/p/1600.avif', 'And 3 more'],
  ])(
    'publishes and prunes, names the files and reports /fail when %s is 28',
    async (name, line, more) => {
      const box = await monitored();
      const old = 'before-restore-20000101T000000Z.dump';
      await writeFile(join(box.backups, old), 'saved');
      const result = await box.run(BACKUP, [], { STORAGE_DRIVER: 's3', [name]: '28' });
      expect(result.ok, result.output).toBe(true);
      expect(result.output).toContain(line);
      expect(result.output).toContain(more);
      expect(result.output).toContain('restore the newer full set');
      expect(result.output).not.toContain(box.root);
      expect(result.output).not.toMatch(/S3 read failed|No backups were pruned|error:/);
      const names = await box.list();
      expect(names).toContainEqual(expect.stringMatching(/^files-.*\.list\.enc$/));
      expect(names.join(' ')).not.toMatch(/\.unfinished|\.partial/);
      expect(names).not.toContain(old);
      const calls = await box.calls();
      expect(calls.join(' ')).toContain('files.cli.js prune');
      expect(calls.filter((call) => call.includes(' s3 cp '))).toEqual([
        expect.stringContaining('.dump.enc'),
        expect.stringContaining('.jsonl'),
        expect.stringContaining('.list.enc'),
      ]);
      expect(await readFile(join(box.root, 'pings'), 'utf8')).toContain('/fail"');
    },
  );

  it('publishes nothing when the dump read fails beside a set that names absent files', async () => {
    const box = await monitored();
    const result = await box.run(BACKUP, [], {
      FINISH_CODE: '28',
      FAIL_AT: 'pg_restore --data-only',
    });
    expect(result.ok).toBe(false);
    expect((await box.list()).join(' ')).not.toMatch(/\.list|\.partial/);
    expect(await readFile(join(box.root, 'pings'), 'utf8')).toContain('/fail"');
  });

  it.each(['--second', 'files.cli.js finish', 'pg_restore --data-only'])(
    'does not publish a list when %s fails',
    async (step) => {
      const box = await monitored();
      const result = await box.run(BACKUP, [], { FAIL_AT: step });
      expect(result.ok).toBe(false);
      expect((await box.list()).join(' ')).not.toMatch(/\.list|\.partial/);
      expect((await box.calls()).filter((line) => line.includes(' s3 cp '))).toHaveLength(2);
      expect(await readFile(join(box.root, 'pings'), 'utf8')).toContain('/fail"');
    },
  );

  it.each(['normal', 'installing', 'rollback'])(
    'exports S3 with the running release and checks with a capable worker (%s)',
    async (mode) => {
      const box = await sandbox(['STORAGE_DRIVER=s3']);
      if (mode === 'rollback') await writeFile(join(box.root, 'releases/previous'), 'r1\n');
      const args = mode === 'installing' ? ['--installing', 'r1'] : [];
      const result = await box.run(BACKUP, args, {
        NO_PROBE: mode === 'normal' ? '' : 'r2',
        // The installing release expects columns the running database does not have.
        NOT_SYNCED: 'r1',
      });
      expect(result.ok, result.output).toBe(true);
      const calls = await box.calls();
      const worker = mode === 'normal' ? 'r2' : 'r1';
      const exports = calls.filter((call) => call.includes('journal.cli.js export'));
      expect(exports).toEqual([expect.stringMatching(/^tag=r2 .*privacy\/journal.cli.js export$/)]);
      const before = calls.find((call) => call.endsWith('files.cli.js probe --backup'))!;
      expect(before).toMatch(new RegExp('^tag=' + worker + ' '));
      expect(before).not.toMatch(/BACKUP_S3_|DATABASE_URL|BACKUP_FILES_DIR/);
      expect(calls.indexOf(before)).toBeLessThan(calls.indexOf(exports[0]!));
      const probe = calls.find((call) => call.endsWith('files.cli.js probe --export --backup'))!;
      expect(probe).toMatch(new RegExp('^tag=' + worker + ' '));
      expect(probe).not.toMatch(/BACKUP_S3_|DATABASE_URL|BACKUP_FILES_DIR/);
      expect(calls.indexOf(probe)).toBeGreaterThan(calls.indexOf(exports[0]!));
      expect(calls.indexOf(probe)).toBeLessThan(
        calls.findIndex((call) => call.includes('--second')),
      );
      expect(await box.list()).toContainEqual(expect.stringMatching(/^files-.*\.list$/));
    },
  );

  it('keeps an expired pre-export journal that no kept journal holds, also while the fs export keeps failing', async () => {
    const box = await monitored();
    const observed = 'journal-20000101T000000Z.observed';
    const expired = 'before-restore-20000101T000000Z.dump';
    for (const name of [observed, expired]) await writeFile(join(box.backups, name), 'saved');
    const at = '2030-01-01T00:00:00Z';
    const entry = { id: 'a', kind: 'wedding', weddingId: 'w', requestedAt: at, executeAt: at };
    const live = join(box.root, 'storage');
    await mkdir(join(live, 'journal'), { recursive: true });
    await writeFile(join(live, 'journal/deletions.jsonl'), JSON.stringify(entry) + '\n');
    const result = await box.run(BACKUP, [], {
      PROBE_STORAGE: '1',
      STORAGE_DRIVER: 'fs',
      ALLOW_LOCAL_STORAGE: 'true',
      FAIL_AT: 'journal.cli.js export',
    });
    expect(result.ok).toBe(false);
    const files = await box.list();
    expect(files).not.toContain(expired);
    expect(files).toContain(observed);
    expect(result.output).toContain(`kept ${observed} past 30 days`);
    expect(files.filter((name) => name.endsWith('.observed'))).toHaveLength(2);
    expect(await readFile(join(box.root, 'pings'), 'utf8')).toContain('/fail"');
  });

  it('removes an expired journal or pre-export copy only when the newest journal holds it', async () => {
    const box = await monitored();
    const at = '2030-01-01T00:00:00Z';
    const request = { kind: 'wedding', weddingId: 'w', requestedAt: at, executeAt: at };
    const pending = JSON.stringify({ ...request, id: 'a' });
    const erased = JSON.stringify({ ...request, id: 'a', executedAt: at });
    const other = JSON.stringify({ ...request, id: 'b', executedAt: at });
    const held = ['journal-20000101T000000Z.jsonl', 'journal-20000102T000000Z.observed'];
    const missing = ['journal-20000103T000000Z.jsonl', 'journal-20000104T000000Z.observed'];
    for (const name of held) await writeFile(join(box.backups, name), pending + '\n');
    for (const name of missing) await writeFile(join(box.backups, name), other + '\n');
    const result = await box.run(BACKUP, [], { REAL_JOURNALS: '1', LIVE_JOURNAL: erased });
    expect(result.ok, result.output).toBe(true);
    const files = await box.list();
    for (const name of held) expect(files).not.toContain(name);
    for (const name of missing) {
      expect(files).toContain(name);
      expect(result.output).toContain(
        `kept ${name} past 30 days: the newest journal does not hold all of it. Import it`,
      );
    }
    expect(result.output).toContain('README, Сроки и место');
    expect((await box.calls()).filter((line) => line.includes('check --covered 4'))).toHaveLength(
      1,
    );
    expect(await readFile(join(box.root, 'pings'), 'utf8')).toContain('/fail"');
  });

  it('keeps an expired journal when no file worker can compare it', async () => {
    const box = await monitored();
    const old = 'journal-20000101T000000Z.observed';
    await writeFile(join(box.backups, old), '{"by":"r2"}\n');
    const result = await box.run(BACKUP, [], { OLD_WORKER: 'r2' });
    expect(result.ok).toBe(false);
    expect(await box.list()).toContain(old);
    expect(result.output).toContain(`kept ${old} past 30 days: it could not be compared`);
    expect((await box.calls()).join(' ')).not.toContain('check --covered');
  });

  it('backs up and restores a first installation without a journal or requests', async () => {
    const box = await sandbox();
    await mkdir(join(box.root, 'storage'));
    const env = {
      JOURNAL_BYTES: '0',
      PROBE_STORAGE: '1',
      STORAGE_DRIVER: 'fs',
      ALLOW_LOCAL_STORAGE: 'true',
    };
    const backup = await box.run(BACKUP, [], env);
    expect(backup.ok, backup.output).toBe(true);
    const files = await box.list();
    const journal = files.find((name) => name.startsWith('journal-'))!;
    expect(await readFile(join(box.backups, journal), 'utf8')).toBe('');
    const dump = join(
      box.backups,
      files.find((name) => name.startsWith('db-'))!,
    );
    const restore = await box.run(RESTORE, [dump, '--yes'], env);
    expect(restore.ok, restore.output).toBe(true);
    expect(restore.output).toContain('exported no entries');
    // Nothing to import: only the replay of the restored requests runs.
    const calls = await box.calls();
    expect(calls.join(' ')).not.toContain('journal.cli.js import');
    expect(calls.some((line) => line.endsWith('sh -c exec node ' + REPLAY))).toBe(true);
    expect(await box.world()).toEqual(restored);
    expect((await box.list()).join(' ')).not.toMatch(/\.observed|\.partial/);
  });

  it.each(['complete', 'incomplete', 'conflicting'])(
    'checks the pre-export S3 snapshot when the backup export is %s',
    async (mode) => {
      const box = await monitored();
      const old = 'before-restore-20000101T000000Z.dump';
      await writeFile(join(box.backups, old), 'saved');
      const at = '2030-01-01T00:00:00Z';
      const request = { kind: 'wedding', weddingId: 'w', requestedAt: at, executeAt: at };
      const first = JSON.stringify({ ...request, id: 'a', executedAt: at });
      const second = JSON.stringify({ ...request, id: 'b', executedAt: at });
      const exported =
        mode === 'complete'
          ? first + '\n' + second
          : mode === 'conflicting'
            ? JSON.stringify({ ...request, id: 'a', cancelledAt: at })
            : second;
      let reads = 0;
      const server = createServer((_req, res) => res.end((reads++ ? exported : first) + '\n'));
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      try {
        const result = await box.run(BACKUP, [], {
          PROBE_STORAGE: '1',
          STORAGE_DRIVER: 's3',
          S3_ENDPOINT: 'http://127.0.0.1:' + (server.address() as AddressInfo).port,
          S3_BUCKET: 'live',
          S3_ACCESS_KEY_ID: 'test',
          S3_SECRET_ACCESS_KEY: 'test',
          LIVE_JOURNAL: exported,
        });
        expect(reads).toBe(2);
        expect(result.ok, result.output).toBe(mode === 'complete');
        expect(result.output).not.toContain(first);
        const files = await box.list();
        const uploads = (await box.calls()).filter((line) => line.includes(' s3 cp '));
        expect(files.includes(old)).toBe(mode !== 'complete');
        expect(files.some((name) => name.includes('.list'))).toBe(mode === 'complete');
        expect(files.join(' ')).not.toContain('.partial');
        expect((await readFile(join(box.root, 'pings'), 'utf8')).includes('/fail"')).toBe(
          mode !== 'complete',
        );
        if (mode === 'conflicting') {
          const saved = files.find((name) => name.endsWith('.observed'))!;
          expect(result.output).toContain('BACKUP_DIR/' + saved);
          expect(await readFile(join(box.backups, saved), 'utf8')).toBe(first + '\n');
          expect(uploads).toHaveLength(1);
        } else {
          expect(files.join(' ')).not.toContain('.observed');
          const name = files.find((file) => file.startsWith('journal-'))!;
          expect(
            (await readFile(join(box.backups, name), 'utf8')).trim().split('\n').sort(),
          ).toEqual([first, second].sort());
          expect(uploads[1]).toContain(name);
          expect(uploads).toHaveLength(mode === 'complete' ? 3 : 2);
          if (mode === 'incomplete') expect(result.output).toContain('Saved their union');
        }
      } finally {
        server.closeAllConnections();
        server.close();
      }
    },
  );

  it('keeps only the dump when the stored S3 journal is not covered by the export', async () => {
    const box = await monitored();
    const result = await box.run(BACKUP, [], {
      STORAGE_DRIVER: 's3',
      FAIL_AT: 'files.cli.js probe --export',
      FAIL_CODE: '23',
    });
    expect(result.ok).toBe(false);
    expect(result.output).toContain('cannot verify the exported deletion journal');
    expect((await box.calls()).filter((line) => line.includes(' s3 cp '))).toEqual([
      expect.stringContaining('.dump.enc'),
    ]);
    expect((await box.list()).join(' ')).not.toMatch(/journal-|\.list|\.partial/);
    expect(await readFile(join(box.root, 'pings'), 'utf8')).toContain('/fail"');
  });

  it('uses one capable worker throughout a release and publishes the manifest last', async () => {
    const box = await monitored();
    const start = Math.floor(Date.now() / 1000);
    const result = await box.run(BACKUP, ['--installing', 'r1'], { OLD_WORKER: 'r2' });
    expect(result.ok, result.output).toBe(true);
    const calls = await box.calls();
    const tool = calls.filter((line) => line.includes('files.cli.js'));
    expect(
      tool.filter((line) => line.endsWith('capabilities --restore --probe --replay --snapshot')),
    ).toHaveLength(2);
    expect(tool.slice(1).every((line) => line.startsWith('tag=r1 '))).toBe(true);
    const steps = [
      'files.cli.js copy',
      ' pg_dump ',
      'journal.cli.js export',
      '--second',
      'files.cli.js finish',
      '/backup/db-',
      '/backup/journal-',
      '/backup/files-',
    ].map((s) => calls.findIndex((line) => line.includes(s)));
    expect(steps).not.toContain(-1);
    expect(steps).toEqual([...steps].sort((a, b) => a - b));
    const limit = Number(
      tool.find((line) => line.includes('files.cli.js copy'))!.match(/copy \S+ (\d+)/)![1],
    );
    expect(limit).toBeGreaterThanOrEqual(start + 900);
    expect(limit).toBeLessThanOrEqual(Math.floor(Date.now() / 1000) + 900);
    const deadlines = tool.filter((line) => / copy | finish /.test(line));
    expect(deadlines).toHaveLength(3);
    expect(Number(deadlines[1]!.split(' ').at(-3))).toBeGreaterThanOrEqual(limit);
    expect(deadlines[2]!.split(' ').at(-1)).toBe(deadlines[1]!.split(' ').at(-3));
    expect(await box.list()).toContainEqual(expect.stringMatching(/^files-.*\.list\.enc$/));
    expect((await box.list()).join(' ')).not.toMatch(/unfinished|partial/);
    expect(await readFile(join(box.root, 'override'), 'utf8')).toContain('mem_limit: 512m');
  });

  it('cannot silently omit files when no available worker supports them', async () => {
    for (const args of [[], ['--installing', 'r3']]) {
      const box = await monitored();
      const result = await box.run(BACKUP, args, { OLD_WORKER: 'r2' });
      expect(result.ok).toBe(false);
      expect((await box.calls()).filter((line) => line.includes(' s3 cp '))).toHaveLength(2);
      expect((await box.list()).join(' ')).not.toMatch(/\.list/);
      expect(await readFile(join(box.root, 'pings'), 'utf8')).toContain('/fail"');
    }
  });

  it('sends each surviving list with its own key, stamp and kind across an encryption change', async () => {
    const box = await monitored();
    const old = ['20990101T000000Z.list', '20990102T000000Z.unfinished.enc'];
    for (const name of old) await writeFile(join(box.backups, 'files-' + name), name);
    const result = await box.run(BACKUP);
    expect(result.ok, result.output).toBe(true);
    expect(result.output).not.toContain('old local copies could not be removed');
    const prune = (await box.calls()).find((call) => call.includes('files.cli.js prune'))!;
    for (const name of old) expect(prune).toContain(name);
  });

  it('defers host expiration until the worker accepts every surviving list', async () => {
    const box = await sandbox();
    const old = 'before-restore-20000101T000000Z.dump';
    await writeFile(join(box.backups, old), 'previous');
    const result = await box.run(BACKUP, [], { FAIL_AT: 'files.cli.js prune', FAIL_CODE: '23' });
    expect(result.output).toContain('old local copies could not be removed');
    expect(await box.list()).toContain(old);
  });

  it.each([-1, 0, 1])(
    'warns from half the journal limit (offset %i) without failing monitoring',
    async (offset) => {
      const box = await monitored();
      const bytes = 8 * 1024 ** 2 + offset;
      const result = await box.run(BACKUP, [], { JOURNAL_BYTES: String(bytes) });
      expect(result.ok, result.output).toBe(true);
      expect(result.output.includes('warning: deletion journal')).toBe(offset >= 0);
      if (offset >= 0) expect(result.output).toContain('restore limit 16 MiB');
      expect(await box.list()).toContainEqual(expect.stringMatching(/\.list\.enc$/));
      expect(await readFile(join(box.root, 'pings'), 'utf8')).not.toContain('/fail');
    },
  );

  it('keeps the pair and reports a failed file step when the journal exceeds the restore limit', async () => {
    const box = await monitored();
    const result = await box.run(BACKUP, [], { JOURNAL_BYTES: String(16 * 1024 ** 2 + 1) });
    expect(result.ok).toBe(false);
    expect(result.output).toContain('deletion journal exceeds the restore size limit');
    expect((await box.list()).join(' ')).not.toMatch(/\.list|\.partial/);
    expect((await box.calls()).filter((line) => line.includes(' s3 cp '))).toHaveLength(2);
    expect(await readFile(join(box.root, 'pings'), 'utf8')).toContain('/fail"');
  });

  it('keeps both newest exceptions and passes only surviving lists to pruning', async () => {
    const box = await sandbox();
    const names = (year: number) => [
      `db-${year}0101T000000Z.dump`,
      `journal-${year}0101T000000Z.jsonl`,
      `files-${year}0101T000000Z.list`,
    ];
    const kept = [...names(2002), ...names(2003).slice(0, 2)];
    const old = [...names(2001), 'files-20030101T000000Z.unfinished'];
    for (const name of [...old, ...kept]) await writeFile(join(box.backups, name), 'copy');
    expect((await box.run(BACKUP, [], { DUMP_FAILS: 'yes' })).ok).toBe(false);
    const left = await box.list();
    for (const name of kept) expect(left).toContain(name);
    for (const name of old) expect(left).not.toContain(name);
    expect((await box.calls()).join(' ')).toContain('files.cli.js prune 2');
    await writeFile(join(box.backups, kept[2]!), 'damaged');
    expect((await box.run(BACKUP, [], { DUMP_FAILS: 'yes' })).output).toContain(
      'old local copies could not be removed',
    );
  });

  it.each(['remove', 'refuse'])(
    'expires the list before its journal and dump (%s)',
    async (mode) => {
      const box = await sandbox();
      const names = [
        'files-20000101T000000Z.list.enc',
        'journal-20000101T000000Z.jsonl',
        'db-20000101T000000Z.dump.enc',
      ];
      // The journal holds only what the export below writes, so the new journal covers it.
      for (const name of names)
        await writeFile(
          join(box.backups, name),
          name.startsWith('journal-') ? '{"by":"r2"}\n' : 'old',
        );
      await writeFile(
        join(box.root, 'bin/rm'),
        `#!/bin/bash
case "$2" in
  *20000101T000000Z*)
    echo "\${2##*/}" >>"$(dirname "$DOCKER_LOG")/removed"
    if [[ $2 == *.list.enc && $MODE == refuse ]]; then exit 1; fi ;;
esac
exec /bin/rm "$@"
`,
        { mode: 0o755 },
      );
      const result = await box.run(BACKUP, [], { MODE: mode });
      expect(result.ok, result.output).toBe(true);
      const removed = await readFile(join(box.root, 'removed'), 'utf8');
      expect(removed.trim().split('\n')).toEqual(mode === 'remove' ? names : names.slice(0, 1));
      const left = await box.list();
      expect(names.filter((name) => left.includes(name))).toEqual(mode === 'remove' ? [] : names);
    },
  );

  it('locks the stand through pruning and shares one five-hour deadline across both passes and coverage', async () => {
    const box = await sandbox();
    const start = Math.floor(Date.now() / 1000);
    const results = await Promise.all([box.run(BACKUP), box.run(BACKUP)]);
    for (const result of results) expect(result.ok, result.output).toBe(true);
    const calls = (await box.calls()).filter((line) => line.includes('files.cli.js'));
    expect(calls.map((line) => line.split('files.cli.js ')[1]!.split(' ')[0])).toEqual(
      Array(2)
        .fill(['capabilities', 'recover', 'copy', 'probe', 'probe', 'copy', 'finish', 'prune'])
        .flat(),
    );
    const limit = Number(calls[2]!.match(/copy \S+ (\d+)/)![1]);
    expect(limit).toBeGreaterThanOrEqual(start + 18000);
    expect(limit).toBeLessThanOrEqual(Math.floor(Date.now() / 1000) + 18000);
    expect(Number(calls[5]!.split(' ').at(-3))).toBeGreaterThanOrEqual(limit);
    expect(calls[6]!.split(' ').at(-1)).toBe(calls[5]!.split(' ').at(-3));
  });

  it('run the deployed release, whatever tag the caller carries', async () => {
    const box = await sandbox();
    const result = await box.run(BACKUP, [], { IMAGE_TAG: 'r3' });
    expect(result.ok).toBe(true);
    const made = composeCalls(await box.calls());
    expect(made.length).toBeGreaterThan(0);
    expect(made.filter((line) => !line.startsWith('tag=r2 '))).toEqual([]);
  });

  it.each([
    ['no release is recorded', null, 'r1 r2', 'no release is recorded'],
    ['the image of the release is gone', 'r2', 'r1', 'is not here'],
  ])('stop before touching anything when %s', async (_case, release, images, message) => {
    const box = await sandbox([], release);
    await writeFile(join(box.backups, 'db-x.dump'), 'x');
    await writeFile(join(box.backups, 'journal-x.jsonl'), '');
    for (const [script, args] of [
      [BACKUP, []],
      [RESTORE, [join(box.backups, 'db-x.dump'), '--yes']],
    ] as const) {
      const result = await box.run(script, [...args], { IMAGES: images });
      expect([result.ok, result.output.includes(message)]).toEqual([false, true]);
    }
    expect(composeCalls(await box.calls())).toEqual([]);
  });

  it('leave the previews of guest lists out of every dump', async () => {
    const box = await sandbox(['BACKUP_KEY_FILE=$ROOT/key']);
    await box.run(BACKUP);
    const dump = (await box.list()).find((name) => name.startsWith('db-'))!;
    await box.run(RESTORE, [join(box.backups, dump), '--yes']);
    const dumps = (await box.calls()).filter((line) => line.includes(' pg_dump '));
    // The nightly copy and the safety copy before the restore.
    expect(dumps).toHaveLength(2);
    for (const line of dumps) expect(line).toContain(' --no-unlogged-table-data ');
  });

  it('restore without building, and keeps the replaced database encrypted', async () => {
    const box = await sandbox(['BACKUP_KEY_FILE=$ROOT/key']);
    await box.run(BACKUP);
    const dump = (await box.list()).find((name) => name.startsWith('db-'))!;
    const result = await box.run(RESTORE, [join(box.backups, dump), '--yes']);
    expect(result).toMatchObject({ ok: true });
    const calls = composeCalls(await box.calls());
    expect(calls.filter((line) => !line.startsWith('tag=r2 '))).toEqual([]);
    expect(calls.join('\n')).not.toContain('ALLOW_LOCAL_STORAGE');
    expect(calls.find((line) => line.includes(' up '))).toContain('--no-build');
    const saved = (await box.list()).filter((name) => name.startsWith('before-restore-'));
    expect(saved).toEqual([expect.stringMatching(/\.dump\.enc$/)]);
    expect((await readFile(join(box.backups, saved[0]!))).toString()).not.toContain('secret-row');
  });

  it('removes unnamed exports after the journal replay, on the live system only', async () => {
    const box = await sandbox(['BACKUP_KEY_FILE=$ROOT/key']);
    await box.run(BACKUP);
    const dump = (await box.list()).find((name) => name.startsWith('db-'))!;
    const step = async (env: Record<string, string>, args: string[] = []) => {
      const before = (await box.calls()).length;
      const result = await box.run(RESTORE, [join(box.backups, dump), ...args], env);
      expect(result).toMatchObject({ ok: true });
      const calls = (await box.calls()).slice(before);
      const at = (text: string) => calls.findIndex((line) => line.includes(text));
      return { replay: at('replay.cli.js'), reconcile: at('reconcile.cli.js'), up: at(' up ') };
    };
    expect(await step({ RESTORE_DB: 'drill' })).toMatchObject({ reconcile: -1 });
    const live = await step({}, ['--yes']);
    // On the started application: one that does not start gets the previous database back.
    expect(live.up).toBeGreaterThan(live.replay);
    expect(live.reconcile).toBeGreaterThan(live.up);
  });

  it('starts the application but reports a failure when exports could not be removed', async () => {
    const box = await sandbox();
    await box.run(BACKUP);
    const dump = (await box.list()).find((name) => name.startsWith('db-'))!;
    const result = await box.run(RESTORE, [join(box.backups, dump), '--yes'], {
      RECONCILE_FAILS: '1',
    });
    expect([result.ok, result.output.includes('reconcile.cli.js')]).toEqual([false, true]);
    expect((await box.calls()).some((line) => line.includes(' up '))).toBe(true);
  });

  it('prunes the copies taken before a restore after thirty days', async () => {
    const box = await sandbox();
    const old = join(box.backups, 'before-restore-20000101T000000Z.dump');
    await writeFile(old, 'erased people');
    const then = new Date(Date.now() - 40 * 86_400_000);
    await utimes(old, then, then);
    await box.run(BACKUP);
    expect((await box.list()).filter((name) => name.startsWith('before-restore-'))).toEqual([]);
  });

  it('prunes local copies by the date in their names, whatever their file times', async () => {
    const box = await sandbox();
    const stamp = (days: number) =>
      new Date(Date.now() - days * 86_400_000).toISOString().replace(/[-:]|\.\d+/g, '');
    const old = [`db-${stamp(31)}.1.dump.enc`, `journal-${stamp(31)}.1.jsonl`];
    const recent = [`db-${stamp(29)}.1.dump.enc`, `before-restore-${stamp(29)}.1.dump`];
    old.push(`before-restore-${stamp(40)}.1.dump`);
    // A copied file gets a time of its own; an old time must not remove a recent copy either.
    const then = new Date(Date.now() - 40 * 86_400_000);
    for (const name of [...old, ...recent]) {
      // What the export below writes, so the new journal holds the expiring one.
      await writeFile(
        join(box.backups, name),
        name.startsWith('journal-') ? '{"by":"r2"}\n' : 'copy',
      );
      await utimes(join(box.backups, name), then, then);
    }
    expect((await box.run(BACKUP)).ok).toBe(true);
    const left = await box.list();
    for (const name of old) expect(left, name).not.toContain(name);
    for (const name of recent) expect(left, name).toContain(name);
  });

  // After a rollback to a release that cannot read the journal, every nightly run fails.
  it('prunes after failed runs too, keeping the newest dump that has its journal', async () => {
    const box = await sandbox();
    const stamp = (days: number) =>
      new Date(Date.now() - days * 86_400_000).toISOString().replace(/[-:]|\.\d+/g, '');
    const kept = [`db-${stamp(40)}.1.dump.enc`, `journal-${stamp(40)}.1.jsonl`];
    const old = [`db-${stamp(50)}.1.dump.enc`, `journal-${stamp(50)}.1.jsonl`];
    // Newer, but without a journal it cannot be restored.
    old.push(`db-${stamp(35)}.1.dump.enc`, `before-restore-${stamp(40)}.1.dump`);
    for (const name of [...kept, ...old]) await writeFile(join(box.backups, name), 'copy');
    const then = new Date(Date.now() - 40 * 86_400_000);
    for (const name of kept) await utimes(join(box.backups, name), then, then);
    const failures: Record<string, string>[] = [{ DUMP_FAILS: '1' }, { NOT_SYNCED: '1' }];
    for (const env of failures) {
      expect((await box.run(BACKUP, [], env)).ok).toBe(false);
      const left = await box.list();
      for (const name of old) expect(left, name).not.toContain(name);
      for (const name of kept) expect(left, name).toContain(name);
    }
    const recent = [`db-${stamp(10)}.1.dump`, `journal-${stamp(10)}.1.jsonl`];
    for (const name of recent) await writeFile(join(box.backups, name), 'copy');
    expect((await box.run(BACKUP, [], { DUMP_FAILS: '1' })).ok).toBe(false);
    const left = await box.list();
    for (const name of kept) expect(left, name).not.toContain(name);
    for (const name of recent) expect(left, name).toContain(name);
  });

  it('refuses to upload a plain dump', async () => {
    const box = await sandbox(['BACKUP_S3_BUCKET=copies']);
    const result = await box.run(BACKUP);
    expect([result.ok, result.output.includes('BACKUP_KEY_FILE')]).toEqual([false, true]);
    expect((await box.calls()).some((line) => line.includes('aws-cli'))).toBe(false);
  });

  it('keeps backup and restore secrets out of traces, output and process arguments', async () => {
    const [password, ping, id, key] = Array.from({ length: 4 }, () =>
      randomBytes(24).toString('hex'),
    );
    const box = await sandbox([
      'BACKUP_KEY_FILE=$ROOT/key',
      `POSTGRES_PASSWORD=${password}`,
      `BACKUP_PING_URL=https://monitor.example/${ping}`,
      'BACKUP_S3_BUCKET=copies',
      `BACKUP_S3_ACCESS_KEY_ID=${id}`,
      `BACKUP_S3_SECRET_ACCESS_KEY=${key}`,
    ]);
    await writeFile(
      join(box.root, 'bin/curl'),
      `#!/bin/bash
cat /proc/$$/cmdline >>"$DOCKER_LOG.args"
grep -qF -f "$(dirname "$DOCKER_LOG")/ping" && echo pinged >>"$DOCKER_LOG"
`,
      { mode: 0o755 },
    );
    await writeFile(join(box.root, 'ping'), ping!);
    const backup = await box.run(BACKUP, [], { SCAN_ARGS: '1' });
    expect(backup.ok).toBe(true);
    expect(backup.output).not.toContain('warning: ');
    const dump = (await box.list()).find((name) => name.endsWith('.dump.enc'))!;
    const restore = await box.run(RESTORE, [join(box.backups, dump), '--yes'], { SCAN_ARGS: '1' });
    expect(restore.ok).toBe(true);
    const calls = await box.calls();
    expect(calls).toContain('pinged');
    expect(calls.filter((call) => call.includes(' s3 cp '))).toHaveLength(3);
    const databaseCalls = calls.filter((call) => call.includes(' -e DATABASE_URL '));
    expect(databaseCalls).toHaveLength(4);
    expect(databaseCalls[0]).toContain('migrate');
    expect(databaseCalls[1]).toContain('journal.cli.js import');
    expect(databaseCalls[2]).toContain('files.cli.js verify-replay');
    expect(databaseCalls[2]).not.toMatch(/BACKUP_S3_|BACKUP_FILES_DIR/);
    expect(databaseCalls[3]).toContain('files.cli.js restore');
    const args = await readFile(join(box.root, 'docker.log.args'), 'utf8');
    for (const marker of [password, ping, id, key, 'a passphrase']) {
      expect((args + calls.join(' ') + backup.output + restore.output).includes(marker!)).toBe(
        false,
      );
    }
  });

  it('checks the live filesystem journal before export, including dangling links', async () => {
    const box = await sandbox();
    expect((await box.run(BACKUP)).ok).toBe(true);
    const line = (await box.calls()).find((call) => call.includes('journal.cli.js export'))!;
    const command = line.split(' worker sh -c ')[1]!;
    const path = join(box.root, 'journal/deletions.jsonl');
    await mkdir(join(box.root, 'journal'));
    await writeFile(join(box.root, 'bin/node'), '#!/bin/sh\necho exported\n', { mode: 0o755 });
    const run = () =>
      promisify(execFile)('/bin/sh', ['-c', command], {
        env: { STORAGE_DRIVER: 'fs', STORAGE_DIR: box.root, PATH: join(box.root, 'bin') },
      });
    expect((await run()).stdout).toContain('exported');
    await symlink(join(box.root, 'absent'), path);
    await expect(run()).rejects.toMatchObject({ code: 1 });
    await rm(path);
    await mkdir(path);
    await expect(run()).rejects.toMatchObject({ code: 1 });
  });

  it('rejects a stale journal even when the exporter exits successfully', async () => {
    const box = await sandbox(['BACKUP_KEY_FILE=$ROOT/key', 'BACKUP_S3_BUCKET=copies']);
    const result = await box.run(BACKUP, [], { NOT_SYNCED: '1' });
    expect(result.ok).toBe(false);
    expect(result.output).toContain('the deletion journal could not be synced (Error).');
    const uploads = (await box.calls()).filter((line) => line.includes(' s3 cp '));
    expect(uploads).toEqual([expect.stringContaining('.dump.enc')]);
    expect(result.output).toContain('only the dump');
    expect((await box.list()).filter((name) => name.startsWith('journal-'))).toEqual([]);
  });

  it.each([
    ['a plain run', [], ['r2']],
    ['the same release', ['--installing', 'r2'], ['r2']],
    ['a release whose image is not here', ['--installing', 'r3'], ['r2']],
    ['an invalid tag', ['--installing', 'r3;'], []],
    ['neither release syncing', ['--installing', 'r1'], ['r2', 'r1']],
  ])('lets no other release export the journal for %s', async (_name, args, exporters) => {
    const box = await sandbox();
    const result = await box.run(BACKUP, args, { NOT_SYNCED: 'r1 r2' });
    expect(result.ok).toBe(false);
    const exports = (await box.calls()).filter((call) => call.includes('journal.cli.js export'));
    expect(exports.map((call) => call.split(' ')[0])).toEqual(exporters.map((tag) => 'tag=' + tag));
    expect((await box.list()).filter((name) => name.startsWith('journal-'))).toEqual([]);
  });

  it('exports with the release being installed when the running one cannot sync', async () => {
    const box = await sandbox();
    const result = await box.run(BACKUP, ['--installing', 'r1'], { NOT_SYNCED: 'r2' });
    expect(result.ok, result.output).toBe(true);
    expect(result.output).toContain('The release being installed exported the deletion journal');
    const files = await box.list();
    expect(files.filter((name) => name.endsWith('.partial'))).toEqual([]);
    const journals = files.filter((name) => name.startsWith('journal-'));
    expect(journals).toHaveLength(1);
    expect(await readFile(join(box.backups, journals[0]!), 'utf8')).toBe('{"by":"r1"}\n');
  });

  it('tells the monitoring address about success and failure, leaving no plain dump', async () => {
    const seen: string[] = [];
    const server = createServer((request, response) => {
      seen.push(request.url!);
      response.end();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    const box = await sandbox([`BACKUP_PING_URL=http://127.0.0.1:${port}/ping`]);
    await box.run(BACKUP);
    const failed = await box.run(BACKUP, [], { DUMP_FAILS: '1' });
    const stale = await box.run(BACKUP, [], { NOT_SYNCED: '1' });
    server.close();
    expect(failed.ok).toBe(false);
    expect(stale.ok).toBe(false);
    expect(seen).toEqual(['/ping', '/ping/fail', '/ping/fail']);
    expect((await box.list()).filter((name) => name.endsWith('.partial'))).toEqual([]);
  });
});

const untouched = { live: 'old', app: 'up', temporary: false, replaced: false };
const restored = { live: 'new', app: 'up', temporary: false, replaced: false };

/** Every step of a live restore, by what Docker is asked, before the application is committed. */
const STEPS = [
  ['checking the journal', 'files.cli.js check --journals'],
  ['creating the temporary database', 'CREATE DATABASE'],
  ['restoring the dump', 'pg_restore -U wedding -d'],
  ['looking at what was restored', '_prisma_migrations'],
  ['migrating the copy', '-e DATABASE_URL migrate'],
  ['stopping the application', 'stop web api worker'],
  ['reading the current journal', 'journal.cli.js export'],
  ['taking the safety copy', 'pg_dump'],
  ['reading the safety copy back', 'pg_restore -f /dev/null'],
  ['checking the live journal', 'files.cli.js check --live'],
  ['replaying the journal', 'journal.cli.js import'],
  ['comparing the replay with the verified journal', 'files.cli.js verify-replay'],
  ['putting back files', 'files.cli.js restore'],
  ['swapping the databases', 'RENAME TO "wedding_replaced_'],
  ['starting the application', 'up -d --wait'],
] as const;
const AFTER = [
  ['dropping the previous database', 'DROP DATABASE*"wedding_replaced_'],
  ['removing unnamed exports', 'reconcile.cli.js'],
] as const;

// Each run encrypts and decrypts several times over.
describe('a restore that goes wrong', { timeout: 30_000 }, () => {
  async function prepared(settings: string[] = ['BACKUP_KEY_FILE=$ROOT/key']) {
    const box = await sandbox(settings);
    await box.run(BACKUP);
    const dump = join(
      box.backups,
      (await box.list()).find((name) => name.startsWith('db-'))!,
    );
    await writeFile(join(box.root, 'docker.log'), '');
    const restore = (env: Record<string, string> = {}, args = ['--yes']) =>
      box.run(RESTORE, [dump, ...args], env);
    return { ...box, dump, restore };
  }
  /** The live database is only ever renamed. */
  const dropsLive = (calls: string[]) =>
    calls.filter((line) => /DROP DATABASE( IF EXISTS)? "?wedding"?( |;|$)/.test(line));

  it.each(['fs', 's3'])(
    'checks the live %s journal read-only before any application stop',
    async (driver) => {
      const box = await prepared([]);
      const dir = join(box.root, 'storage/journal');
      await mkdir(dir, { recursive: true });
      const file = join(dir, 'deletions.jsonl');
      await writeFile(file, 'broken');
      const requests: string[] = [];
      const server = createServer((req, res) => {
        requests.push(req.method + ' ' + req.url);
        res.writeHead(403);
        res.end('<Error><Code>NoSuchKey</Code></Error>');
      });
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      try {
        const result = await box.restore({
          PROBE_STORAGE: '1',
          STORAGE_DRIVER: driver,
          S3_ENDPOINT: 'http://127.0.0.1:' + (server.address() as AddressInfo).port,
          S3_BUCKET: 'live',
          S3_ACCESS_KEY_ID: 'test',
          S3_SECRET_ACCESS_KEY: 'test',
        });
        expect(result.ok, result.output).toBe(false);
        expect(result.output).toContain('journal/deletions.jsonl');
        const calls = (await box.calls()).join(' ');
        expect(calls).toContain('files.cli.js probe');
        expect(calls).not.toMatch(/ stop |journal.cli.js export|journal.cli.js import|RENAME TO/);
        expect(await box.world()).toEqual(untouched);
        expect(await readFile(file, 'utf8')).toBe('broken');
        if (driver === 's3')
          expect(requests).toEqual([expect.stringMatching(/^GET .*journal\/deletions.jsonl/)]);
        else expect(requests).toEqual([]);
      } finally {
        server.closeAllConnections();
        server.close();
      }
    },
  );

  it.each([false, true])('checks S3 listing access before stopping (legacy %s)', async (legacy) => {
    const box = await prepared([]);
    if (legacy) await rm(box.dump.replace('/db-', '/files-').replace('.dump', '.list'));
    const requests: string[] = [];
    const server = createServer((req, res) => {
      const list = req.url!.includes('list-type');
      requests.push(req.method + (list ? ' list' : ' journal'));
      if (list) {
        res.writeHead(403);
        res.end('<Error><Code>AccessDenied</Code></Error>');
      } else res.end();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const result = await box.restore(
        {
          PROBE_STORAGE: '1',
          STORAGE_DRIVER: 's3',
          S3_BUCKET: 'live',
          S3_ENDPOINT: 'http://127.0.0.1:' + (server.address() as AddressInfo).port,
          S3_ACCESS_KEY_ID: 'test',
          S3_SECRET_ACCESS_KEY: 'test',
        },
        legacy ? ['--without-files', '--yes'] : ['--yes'],
      );
      expect(result.ok, result.output).toBe(false);
      expect(result.output).toContain('listing permissions');
      expect(requests).toEqual(['GET journal', 'GET list']);
      expect((await box.calls()).join(' ')).not.toMatch(/ stop |CREATE DATABASE|RENAME TO/);
      expect(await box.world()).toEqual(untouched);
    } finally {
      server.closeAllConnections();
      server.close();
    }
  });

  it('refuses an unlistable filesystem before stopping even without files', async () => {
    const box = await prepared([]);
    await rm(box.dump.replace('/db-', '/files-').replace('.dump', '.list'));
    const root = join(box.root, 'storage');
    await mkdir(root);
    await box.denyRead(root, true);
    try {
      const result = await box.restore({ PROBE_STORAGE: '1', STORAGE_DRIVER: 'fs' }, [
        '--without-files',
        '--yes',
      ]);
      expect(result.ok, result.output).toBe(false);
      expect(result.output).toContain('listing permissions');
      expect((await box.calls()).join(' ')).not.toMatch(/ stop |CREATE DATABASE|RENAME TO/);
      expect(await box.world()).toEqual(untouched);
    } finally {
      await chmod(root, 0o700);
    }
  });

  it.each([false, true])(
    'checks the running S3 export on restore (rollback %s)',
    async (rollback) => {
      const box = await prepared([]);
      if (rollback) await writeFile(join(box.root, 'releases/previous'), 'r1\n');
      const result = await box.restore({ STORAGE_DRIVER: 's3', NO_PROBE: rollback ? 'r2' : '' });
      expect(result.ok, result.output).toBe(true);
      const calls = await box.calls();
      const worker = rollback ? 'r1' : 'r2';
      const probes = calls.filter((line) => line.includes('files.cli.js probe'));
      expect(probes).toHaveLength(2);
      expect(probes.every((line) => line.startsWith('tag=' + worker + ' '))).toBe(true);
      expect(calls.find((line) => line.includes('journal.cli.js export'))).toMatch(
        /^tag=r2 .*privacy\/journal.cli.js export$/,
      );
      expect(calls.join(' ')).toMatch(
        /files.cli.js probe .* stop web api worker .*journal.cli.js export .*files.cli.js probe --export .*journal.cli.js import/,
      );
      expect(await box.world()).toEqual(restored);
    },
  );

  it.each([
    ['fails after the stop', true, { FAIL_AT: 'pg_dump' }],
    ['is terminated after the stop', true, { KILL_AT: 'pg_dump', KILL_WITH: 'TERM' }],
    ['fails before the stop', false, { FAIL_AT: 'CREATE DATABASE' }],
    ['succeeds', false, {}],
  ] as const)(
    'when a restore %s, keeps the live journal read before the stop: %s',
    async (_, kept, env) => {
      const box = await prepared([]);
      const at = '2030-01-01T00:00:00Z';
      const live = JSON.stringify({
        id: 'a',
        kind: 'wedding',
        weddingId: 'w',
        requestedAt: at,
        executeAt: at,
      });
      await mkdir(join(box.root, 'storage/journal'), { recursive: true });
      await writeFile(join(box.root, 'storage/journal/deletions.jsonl'), live + '\n');
      const result = await box.restore({
        PROBE_STORAGE: '1',
        STORAGE_DRIVER: 'fs',
        ALLOW_LOCAL_STORAGE: 'true',
        LIVE_JOURNAL: live,
        ...env,
      });
      const failed = Object.keys(env).length > 0;
      expect(result.ok, result.output).toBe(!failed);
      const files = await box.list();
      const observed = files.filter((name) => name.endsWith('.observed'));
      expect(observed).toHaveLength(kept ? 1 : 0);
      if (kept) {
        expect(observed[0]).toMatch(/^journal-\d{8}T\d{6}Z\.\d{9}\.observed$/);
        expect(result.output).toContain('remains in BACKUP_DIR/' + observed[0]);
        expect(await readFile(join(box.backups, observed[0]!), 'utf8')).toBe(live + '\n');
      }
      expect(files.join(' ')).not.toContain('.partial');
      expect(await box.world()).toEqual(failed ? untouched : restored);
    },
  );

  it('names the error that kept the live journal behind', async () => {
    const box = await prepared([]);
    const result = await box.restore({ NOT_SYNCED: '1' });
    expect(result.ok).toBe(false);
    expect(result.output).toContain('could not be brought up to date (Error).');
    expect(await box.world()).toEqual(untouched);
  });

  it('stops before replay when the fresh S3 read contradicts the export', async () => {
    const box = await prepared([]);
    const result = await box.restore({
      STORAGE_DRIVER: 's3',
      FAIL_AT: 'files.cli.js probe --export',
    });
    expect(result.ok).toBe(false);
    expect(result.output).toContain('cannot verify the exported deletion journal');
    expect((await box.calls()).join(' ')).not.toMatch(/journal.cli.js import|RENAME TO/);
    expect(await box.world()).toEqual(untouched);
  });

  it('explains which worker to load when the format and limit match but the probe is absent', async () => {
    const box = await prepared([]);
    const result = await box.restore({ NO_PROBE: 'r2' });
    expect(result.ok).toBe(false);
    expect(result.output).toMatch(/no compatible local file worker.*live storage probe/);
    expect(result.output).toContain('docker load -i worker.tar');
    expect((await box.calls()).join(' ')).not.toMatch(/ recover| stop |CREATE DATABASE/);
  });

  it('requires a worker that can supply the checked snapshot before stopping', async () => {
    const box = await prepared([]);
    const result = await box.restore({ NO_SNAPSHOT: 'r2' });
    expect(result.ok).toBe(false);
    expect(result.output).toContain('no compatible local file worker');
    expect((await box.calls()).join(' ')).not.toMatch(/ stop |CREATE DATABASE/);
  });

  it('selects a worker that can compare the replay even if the current one has the live probe', async () => {
    const box = await prepared([]);
    await writeFile(join(box.root, 'releases/previous'), 'r1\n');
    const result = await box.restore({ NO_REPLAY: 'r2' });
    expect(result.ok, result.output).toBe(true);
    const calls = await box.calls();
    expect(calls.find((line) => line.includes('journal.cli.js import'))).toMatch(/^tag=r2 /);
    expect(calls.find((line) => line.includes('files.cli.js verify-replay'))).toMatch(/^tag=r1 /);
  });

  it.each([
    ['live', false, false, false],
    ['live with exit 75', false, false, true],
    ['live without files', false, true, false],
    ['rehearsal', true, false, false],
    ['rehearsal with exit 75', true, false, true],
    ['rehearsal without files', true, true, false],
  ] as const)(
    'stops before file work and swap on a journal mismatch (%s)',
    async (_, scratch, legacy, unconfirmed) => {
      const box = await prepared([]);
      if (legacy) await rm(box.dump.replace('/db-', '/files-').replace('.dump', '.list'));
      const result = await box.restore(
        {
          LIVE_JOURNAL: 'live-only',
          MISMATCH: '1',
          ...(scratch ? { RESTORE_DB: 'drill' } : {}),
          ...(unconfirmed ? { FAIL_AT: 'journal.cli.js import', FAIL_CODE: '75' } : {}),
        },
        [...(scratch ? [] : ['--yes']), ...(legacy ? ['--without-files'] : [])],
      );
      expect(result.ok).toBe(false);
      expect(result.output).toMatch(
        /verified deletion journal.*storage responses for journal\/deletions.jsonl.*repeat the restore/,
      );
      const calls = (await box.calls()).join(' ');
      expect(calls).toMatch(
        /journal.cli.js import .* -e DATABASE_URL .*files.cli.js verify-replay/,
      );
      expect(calls).not.toMatch(/files.cli.js (restore|expire)|RENAME TO|reconcile.cli.js/);
      if (scratch) expect(calls).not.toMatch(/ stop | up /);
      else expect(calls).toMatch(/ stop web api worker .*verify-replay .* up -d --wait/);
      expect(await box.world()).toEqual(untouched);
      expect(await box.list()).not.toContain('.restore-run');
    },
  );

  it('checks before stopping, puts back after replay, then clears the record against the live database', async () => {
    const box = await prepared();
    const result = await box.restore();
    expect(result.ok, result.output).toBe(true);
    const calls = await box.calls();
    const steps = [
      'files.cli.js check --journals',
      'stop web api worker',
      'journal.cli.js import',
      'files.cli.js verify-replay',
      'files.cli.js restore',
      'RENAME TO "wedding_replaced_',
      ' up -d ',
      'files.cli.js recover',
    ].map((text) => calls.findLastIndex((call) => call.includes(text)));
    expect(steps).not.toContain(-1);
    expect(steps).toEqual([...steps].sort((a, b) => a - b));
    expect(calls[steps[3]!]).toContain('-e DATABASE_URL ');
    expect(calls[steps[4]!]).toContain('-e DATABASE_URL ');
    expect(calls[steps[7]!]).not.toContain('-e DATABASE_URL ');
    expect(await box.list()).not.toContain('.restore-run');
  });

  it('refuses a missing copy before stopping unless explicitly allowed on both steps', async () => {
    const box = await prepared();
    const env = { MISSING_COPY: '1' };
    const refused = await box.restore(env);
    expect(refused.ok).toBe(false);
    expect(refused.output).toContain('"missing":1');
    expect((await box.calls()).join(' ')).not.toMatch(/ stop |CREATE DATABASE/);
    const allowed = await box.restore(env, ['--allow-missing-files', '--yes']);
    expect(allowed.ok, allowed.output).toBe(true);
    expect(
      (await box.calls()).filter((line) => line.includes('--allow-missing-files')),
    ).toHaveLength(2);
  });

  it('names the files a set lacks and the way out before stopping anything', async () => {
    const box = await prepared();
    const env = { ABSENT_FILE: 'weddings/w/site/p/1600.avif' };
    const refused = await box.restore(env, ['--yes']);
    expect(refused.ok).toBe(false);
    expect(refused.output).toContain('Absent from live storage: weddings/w/site/p/1600.avif');
    expect(refused.output).toMatch(/already missing from live storage when files-\S+ was made/);
    expect(refused.output).toContain('Add --allow-missing-files to restore without them');
    expect(refused.output).not.toContain('only for missing copies');
    expect((await box.calls()).join(' ')).not.toMatch(/ stop |CREATE DATABASE/);
    const allowed = await box.restore(env, ['--allow-missing-files', '--yes']);
    expect(allowed.ok, allowed.output).toBe(true);
  });

  it('gives the advice for missing copies and for absent files when a set lacks both', async () => {
    const box = await prepared();
    const env = { MISSING_COPY: '1', ABSENT_FILE: 'weddings/w/site/p/1600.avif' };
    const refused = await box.restore(env, ['--yes']);
    expect(refused.ok).toBe(false);
    expect(refused.output).toContain('Use --allow-missing-files only for missing copies');
    expect(refused.output).toMatch(
      /check failed before stopping the application\. Check the named copies in BACKUP_DIR\/files against files-\S+\. These files were already missing/,
    );
    expect((await box.calls()).join(' ')).not.toMatch(/ stop |CREATE DATABASE/);
  });

  it('requires explicit consent for a missing list and never bypasses a damaged one', async () => {
    const box = await prepared();
    const list = join(
      box.backups,
      (await box.list()).find((n) => n.endsWith('.list.enc'))!,
    );
    await writeFile(list, 'damaged');
    for (const flag of ['--allow-missing-files', '--without-files']) {
      expect((await box.restore({}, ['--yes', flag])).ok).toBe(false);
    }
    await rm(list);
    const absent = await box.restore();
    expect(absent.ok).toBe(false);
    expect(absent.output).toContain('--without-files');
    expect((await box.calls()).join(' ')).not.toMatch(/ stop |CREATE DATABASE/);
    expect((await box.restore({}, ['--yes', '--without-files'])).ok).toBe(true);
    expect((await box.calls()).join(' ')).toMatch(
      /journal.cli.js import .*files.cli.js expire .*RENAME TO/,
    );
  });

  it.each(['original', 'newer', 'current'])(
    'stops before replay on a failed %s read, even exit 75',
    async (fail) => {
      const box = await prepared();
      await writeFile(join(box.backups, 'journal-20990101T000000Z.jsonl'), '{"by":"r2"}\nnewer');
      await writeFile(
        join(box.root, 'bin/cat'),
        `#!/bin/bash
case "$1" in
  */journal-2099*) part=newer ;;
  */journal-*) part=original ;;
  */tmp.*) if grep -q '^{"by":' "$1"; then part=current; fi ;;
esac
if [ "$part" = "$BAD_READ" ]; then echo "$1" >&2; exit 75; fi
exec /bin/cat "$@"
`,
        { mode: 0o755 },
      );
      const result = await box.restore({ BAD_READ: fail });
      expect(result.ok).toBe(false);
      expect(result.output).not.toContain(box.backups);
      expect((await box.calls()).join(' ')).not.toMatch(/journal.cli.js import|RENAME TO/);
      expect(await box.world()).toEqual(untouched);
    },
  );

  it('maps import exit 75 to a fatal failure before executing replay', async () => {
    const box = await prepared();
    expect((await box.restore()).ok).toBe(true);
    const command = (await box.calls())
      .find((line) => line.includes('journal.cli.js import'))!
      .split(' sh -c ')[1]!;
    await expect(
      promisify(execFile)('bash', ['-c', 'node() { return 75; }; ' + command]),
    ).rejects.toMatchObject({ code: 1 });
  });

  it('does not print the private backup path on a failed restore marker rename', async () => {
    const box = await prepared();
    await writeFile(join(box.root, 'bin/mv'), '#!/bin/bash\necho "$*" >&2; exit 1\n', {
      mode: 0o755,
    });
    const result = await box.restore();
    expect(result.ok).toBe(false);
    expect(result.output).not.toContain(box.backups);
  });

  async function journals() {
    const box = await prepared();
    const saved = (await box.list()).find((n) => n.endsWith('.jsonl'))!;
    const original = join(box.backups, saved);
    const first = await readFile(original, 'utf8');
    const list = join(
      box.backups,
      (await box.list()).find((n) => n.endsWith('.list.enc'))!,
    );
    const add = async (stamp: string, data: string, folder = box.backups) => {
      const journal = join(folder, `journal-${stamp}.jsonl`);
      const manifest = join(folder, `files-${stamp}.list.enc`);
      await writeFile(journal, data);
      const hash = createHash('sha256').update(data).digest('hex');
      await writeFile(manifest, JSON.stringify([stamp, '0', hash, String(data.length), hash]));
      return { journal, manifest };
    };
    return { ...box, original, first, list, add };
  }

  it.each(['dump', 'journal', 'backup'])(
    'refuses a partial %s directory listing before recovery or stop',
    async (folder) => {
      const box = await journals();
      const selected = await box.add('20990101T000000Z', box.first, box.root);
      await failListing(box.root);
      const directory = join(box.root, 'other');
      await mkdir(directory);
      await writeFile(join(directory, 'db-x.dump.partial'), 'keep');
      const result = await box.restore(
        {
          BACKUP_DIR: directory,
          FAIL_LISTING:
            folder === 'dump' ? box.backups : folder === 'journal' ? box.root : directory,
        },
        [selected.journal, '--yes'],
      );
      expect(result.ok).toBe(false);
      expect(result.output).toContain('cannot list');
      expect(result.output).not.toContain(box.root);
      expect((await box.calls()).join(' ')).not.toMatch(
        / stop |CREATE DATABASE|files.cli.js recover/,
      );
      expect(await readFile(join(directory, 'db-x.dump.partial'), 'utf8')).toBe('keep');
    },
  );

  async function localNeighbour() {
    const box = await prepared([]);
    const stamp = box.dump.split('/db-').at(-1)!.split('.dump')[0]!;
    const at = '2030-01-01T00:00:00Z';
    const erased =
      JSON.stringify({
        id: 'a',
        kind: 'wedding',
        weddingId: 'w',
        requestedAt: at,
        executeAt: at,
        executedAt: at,
      }) + '\n';
    const middle = '20980101T000000Z.123';
    const dump = digest(await readFile(box.dump));
    const codec = new Codec(Buffer.alloc(0));
    for (const id of [stamp, middle, '20990101T000000Z']) {
      const data = Buffer.from(id === middle ? erased : '');
      await writeFile(join(box.backups, `journal-${id}.jsonl`), data);
      await writeFile(
        join(box.backups, `files-${id}.list`),
        codec.encode({
          ...unfinished(id, 'local', []),
          kind: 'manifest',
          dump,
          journal: digest(data),
          gone: 0,
        }),
      );
    }
    const name = `journal-${middle}.jsonl`;
    const env = {
      REAL_JOURNALS: '1',
      RESTORE_DB: 'drill',
      BACKUP_FILES_DIR: join(box.backups, 'files'),
    };
    return { ...box, name, middle, erased, env, journal: join(box.backups, name) };
  }

  it.each(['manual', 'clock rollback', 'second directory'])(
    'blocks an unreadable failed-step journal before recovery and stop (%s)',
    async (scenario) => {
      const box = await localNeighbour();
      const { journal, name, middle, env } = box;
      await rm(join(box.backups, `files-${middle}.list`));
      const latest = 'journal-20990101T000000Z.jsonl';
      const original = box.dump.replace('/db-', '/journal-').replace('.dump', '.jsonl');
      const args = scenario === 'manual' ? [original] : [];
      if (scenario === 'second directory') {
        const selected = join(box.root, latest);
        await rename(join(box.backups, latest), selected);
        await rename(journal, join(box.root, name));
        args.push(selected);
      }
      const path = scenario === 'second directory' ? join(box.root, name) : journal;
      await box.denyRead(path);
      const refused = await box.restore({ ...env, RESTORE_DB: '' }, [...args, '--yes']);
      expect(refused.ok).toBe(false);
      expect(refused.output).toContain(name);
      expect(refused.output).toMatch(/permissions/i);
      expect(refused.output).toMatch(/erasures recorded only there will come back/i);
      expect(refused.output).not.toContain(box.root);
      expect((await box.calls()).join(' ')).not.toMatch(/ recover| stop |CREATE DATABASE| import/);
    },
  );

  it('does not treat a partial source read as a completely read damaged journal', async () => {
    const box = await localNeighbour();
    await rm(join(box.backups, `files-${box.middle}.list`));
    await writeFile(box.journal, '\n' + box.erased);
    await failRead(box.root);
    const refused = await box.restore({ ...box.env, PARTIAL: box.journal }, []);
    expect(refused.ok).toBe(false);
    expect(refused.output).toContain(box.name);
    expect((await box.calls()).join(' ')).not.toMatch(/ stop |CREATE DATABASE| import/);
  });

  it.each(['neighbour', 'manual', 'automatic', 'dump'])(
    'names an unreadable listed journal and accepts a verified replacement (%s)',
    async (role) => {
      const box = await localNeighbour();
      const { journal, name, env, erased } = box;
      const original = box.dump.replace('/db-', '/journal-').replace('.dump', '.jsonl');
      const file = role === 'dump' ? original : journal;
      const basename = file.split('/').at(-1)!;
      const replacement = join(box.root, basename);
      await writeFile(replacement, await readFile(file));
      if (role === 'automatic') {
        await rm(join(box.backups, 'journal-20990101T000000Z.jsonl'));
        await rm(join(box.backups, 'files-20990101T000000Z.list'));
      }
      await box.denyRead(file);
      const refused = await box.restore(env, role === 'manual' ? [journal] : []);
      expect(refused.ok).toBe(false);
      expect(refused.output).toContain(basename);
      expect(refused.output).toMatch(/permissions/i);
      expect(refused.output).toMatch(/same name/i);
      expect(refused.output).toMatch(/second argument.*another folder/i);
      if (role === 'dump') expect(refused.output).not.toMatch(/last resort/i);
      else expect(refused.output).toContain(`files-${box.middle}.list`);
      expect((await box.calls()).join(' ')).not.toMatch(/ stop |CREATE DATABASE| import/);
      const restored = await box.restore(env, [replacement]);
      expect(restored.ok, restored.output).toBe(true);
      expect(await readFile(join(box.root, 'replayed'), 'utf8')).toBe(erased);
      if (role !== 'neighbour') return;
      await chmod(journal, 0o600);
      expect((await box.restore(env, [])).ok).toBe(true);
      await rename(replacement, journal);
      expect((await box.restore(env, [])).ok).toBe(true);
      await box.denyRead(journal);
      const saved = join(box.root, 'aside');
      await mkdir(saved);
      const list = `files-${box.middle}.list`;
      await rename(journal, join(saved, name));
      await rename(join(box.backups, list), join(saved, list));
      expect((await box.restore(env, [])).ok).toBe(true);
      expect(await readFile(join(box.root, 'replayed'), 'utf8')).toBe('');
    },
  );

  it('gives the same local recovery for a damaged automatically or manually selected list', async () => {
    const box = await localNeighbour();
    const { env, erased, journal, middle } = box;
    await rm(join(box.backups, 'journal-20990101T000000Z.jsonl'));
    await rm(join(box.backups, 'files-20990101T000000Z.list'));
    const list = `files-${middle}.list`;
    await writeFile(join(box.backups, list), 'damaged');
    for (const args of [[], [journal]]) {
      const refused = await box.restore(env, args);
      expect(refused.ok).toBe(false);
      expect(refused.output).toContain(list);
      expect(refused.output).toMatch(/outside both folders/i);
      expect(refused.output).toContain(`leave ${box.name} in place`);
    }
    await rename(join(box.backups, list), join(box.root, 'saved'));
    const restored = await box.restore(env, []);
    expect(restored.ok, restored.output).toBe(true);
    expect(await readFile(join(box.root, 'replayed'), 'utf8')).toBe(erased);
  });

  it.each(['dump', 'list', 'journal', 'key'])(
    'identifies an unreadable %s without revealing the directory',
    async (role) => {
      const box = await journals();
      const file = {
        dump: box.dump,
        list: box.list,
        journal: box.original,
        key: join(box.root, 'key'),
      }[role]!;
      await box.denyRead(file);
      const refused = await box.restore();
      expect(refused.ok).toBe(false);
      expect(refused.output).toContain(
        role === 'key' ? 'BACKUP_KEY_FILE' : file.split('/').at(-1)!,
      );
      expect(refused.output).toMatch(/permissions/i);
      expect(refused.output).not.toContain(box.root);
      expect((await box.calls()).join(' ')).not.toMatch(/ stop |CREATE DATABASE/);
    },
  );

  it.each(['dump', 'list', 'journal', 'key'])('refuses a symlink for the %s', async (role) => {
    const box = await journals();
    const file = {
      dump: box.dump,
      list: box.list,
      journal: box.original,
      key: join(box.root, 'key'),
    }[role]!;
    const saved = join(box.root, 'intact');
    await rename(file, saved);
    await symlink(saved, file);
    const refused = await box.restore();
    expect(refused.ok).toBe(false);
    expect(refused.output).toContain(role === 'key' ? 'BACKUP_KEY_FILE' : file.split('/').at(-1)!);
    expect((await box.calls()).join(' ')).not.toMatch(/ stop |CREATE DATABASE/);
  });

  it.each(['list', 'journal'])(
    'names a %s that fails while streaming after preflight',
    async (role) => {
      const box = await localNeighbour();
      const name = role === 'journal' ? box.name : `files-${box.middle}.list`;
      await failRead(box.root);
      const result = await box.restore(
        { ...box.env, PARTIAL: join(box.backups, name), STREAM_ONLY: '1' },
        [],
      );
      expect(result.ok).toBe(false);
      expect(result.output).toContain('Cannot read ' + name + ' completely');
      expect(result.output).toMatch(/permissions/i);
      expect((await box.calls()).join(' ')).not.toMatch(/ stop |CREATE DATABASE| import/);
    },
  );

  it.each(['manual', 'automatic'])('blocks an unreadable unlisted %s selection', async (role) => {
    const box = await localNeighbour();
    const file = join(box.backups, 'journal-20990101T000000Z.jsonl');
    await rm(join(box.backups, 'files-20990101T000000Z.list'));
    await box.denyRead(file);
    const result = await box.restore(box.env, role === 'manual' ? [file] : []);
    expect(result.ok).toBe(false);
    expect(result.output).toContain('journal-20990101T000000Z.jsonl');
    expect(result.output).not.toMatch(/second argument.*another folder/i);
    expect((await box.calls()).join(' ')).not.toMatch(/ stop |CREATE DATABASE| import/);
  });

  it('names a completely read damaged neighbour that can safely be skipped', async () => {
    const box = await localNeighbour();
    const name = 'journal-20000101T000000Z.jsonl';
    await writeFile(join(box.backups, name), box.erased + '{');
    const result = await box.restore(box.env, []);
    expect(result.ok, result.output).toBe(true);
    expect(result.output).toContain('skipped damaged ' + name);
    expect(await readFile(join(box.root, 'replayed'), 'utf8')).toBe(box.erased);
  });

  it.each(['dump', 'journal'])(
    'names the unlistable %s directory and offers local advice',
    async (role) => {
      const box = await localNeighbour();
      const folder = join(box.root, 'other');
      await mkdir(folder);
      const selected = join(folder, 'journal-20990101T000000Z.jsonl');
      await writeFile(selected, '');
      const blocked = role === 'dump' ? box.backups : folder;
      try {
        await box.denyRead(blocked, true);
        const args = [selected, '--yes'];
        const env = { ...box.env, RESTORE_DB: '' };
        const result = await box.restore(env, args);
        expect(result.ok).toBe(false);
        expect(result.output).toContain('cannot list the ' + role + ' directory');
        expect(result.output).toMatch(/permissions/i);
        expect(result.output).not.toContain(box.root);
        expect((await box.calls()).join(' ')).not.toMatch(/ recover| stop |CREATE DATABASE/);
      } finally {
        await chmod(blocked, 0o700);
      }
    },
  );

  it('identifies the dump and list on a checksum mismatch', async () => {
    const box = await localNeighbour();
    await writeFile(box.dump, 'wrong dump');
    const result = await box.restore(box.env, []);
    expect(result.ok).toBe(false);
    const dump = box.dump.split('/').at(-1)!;
    expect(result.output).toContain(dump);
    expect(result.output).toContain(dump.replace('db-', 'files-').replace('.dump', '.list'));
    expect(result.output).not.toContain(box.root);
  });

  it.each(['missing', 'unreadable', 'linked', 'truncated'])(
    'names a %s local copy before stop',
    async (mode) => {
      const box = await localNeighbour();
      const stamp = box.dump.split('/db-').at(-1)!.split('.dump')[0]!;
      const codec = new Codec(Buffer.alloc(0));
      const { entry, body } = codec.pack(
        'weddings/w/site/p/480.avif',
        Buffer.from('image'),
        new Date(),
      );
      const list = codec.encode({
        ...unfinished(stamp, 'local', [entry]),
        kind: 'manifest',
        dump: digest(await readFile(box.dump)),
        journal: digest(Buffer.alloc(0)),
        gone: 0,
      });
      await writeFile(join(box.backups, `files-${stamp}.list`), list);
      const [, day, name] = entry.copy.split('/');
      const copy = join(box.backups, entry.copy);
      await mkdir(join(box.backups, 'files', day!));
      if (mode === 'linked') await symlink(box.dump, copy);
      if (mode === 'truncated') await writeFile(copy, '');
      if (mode === 'unreadable') {
        await writeFile(copy, body);
        await box.denyRead(copy);
      }
      const result = await box.restore(
        box.env,
        mode === 'missing' ? [] : ['--allow-missing-files'],
      );
      expect(result.ok).toBe(false);
      expect(result.output).toContain(name);
      expect(result.output).toContain('BACKUP_DIR/files');
      expect(result.output).not.toContain(box.root);
      expect(result.output).not.toContain(entry.key);
      expect((await box.calls()).join(' ')).not.toMatch(/ stop |CREATE DATABASE| import/);
    },
  );

  it('uses only a list-confirmed named replacement for a damaged neighbour without a bucket', async () => {
    const box = await localNeighbour();
    const { name, journal, env, erased } = box;
    await writeFile(journal, '{');
    const refused = await box.restore(env, []);
    expect(refused.ok).toBe(false);
    expect(refused.output).toContain(name);
    expect(refused.output).toMatch(/replace.*same name/i);
    expect(refused.output).toMatch(/second argument.*another folder/i);
    expect(refused.output).not.toContain(box.root);
    const replacement = join(box.root, name);
    await writeFile(replacement, erased.replace('"w"', '"x"'));
    const wrong = await box.restore(env, [replacement]);
    expect(wrong.ok).toBe(false);
    expect(wrong.output).toContain(name);
    expect((await box.calls()).join(' ')).not.toMatch(/ stop |CREATE DATABASE/);
    await writeFile(replacement, erased);
    const restored = await box.restore(env, [replacement]);
    expect(restored.ok, restored.output).toBe(true);
    expect(restored.output).toContain(name);
    expect(restored.output).not.toContain('skipped');
    expect(await readFile(join(box.root, 'replayed'), 'utf8')).toBe(erased);
    expect(await readFile(journal, 'utf8')).toBe('{');
    await rename(replacement, journal);
    expect((await box.restore(env, [])).ok).toBe(true);
  });

  it('explains the loss and refuses an unconfirmed erasure after setting aside only the list', async () => {
    const box = await localNeighbour();
    const { journal, middle, env, erased } = box;
    const list = `files-${middle}.list`;
    await writeFile(journal, erased + '{');
    const refused = await box.restore(env, []);
    expect(refused.ok).toBe(false);
    expect(refused.output).toContain(list);
    expect(refused.output).toMatch(/erasures.*lost/i);
    expect(refused.output).toMatch(/leave .*jsonl in place/i);
    expect(refused.output).toMatch(/unconfirmed entry.*block/i);
    await rename(join(box.backups, list), join(box.root, list));
    const damaged = await box.restore(env, []);
    expect(damaged.ok).toBe(false);
    expect(damaged.output).toContain(box.name);
    expect(damaged.output).toMatch(/intact local copy/i);
    expect((await box.calls()).join(' ')).not.toMatch(/ stop |CREATE DATABASE/);
    await writeFile(journal, erased.trimEnd());
    const restored = await box.restore(env, []);
    expect(restored.ok, restored.output).toBe(true);
    expect(await readFile(join(box.root, 'replayed'), 'utf8')).toBe(erased);
  });

  it('gives local instructions for a missing journal and never substitutes an unlisted namesake', async () => {
    const box = await localNeighbour();
    const { journal, name, middle, env } = box;
    const other = join(box.root, name);
    await rename(journal, other);
    const missing = await box.restore(env, []);
    expect(missing.ok).toBe(false);
    expect(missing.output).toContain(name);
    expect(missing.output).toMatch(/intact local copy.*beside its list/i);
    await rename(join(box.backups, `files-${middle}.list`), join(box.root, 'saved'));
    await rename(other, journal);
    await writeFile(other, '');
    const unlisted = await box.restore(env, [other]);
    expect(unlisted.ok).toBe(false);
    expect(unlisted.output).toMatch(/could not be verified.*original matching .list/i);
    expect((await box.calls()).join(' ')).not.toMatch(/ stop |CREATE DATABASE/);
  });

  it('keeps the erasure after moving only the damaged neighbouring list without a bucket', async () => {
    const box = await prepared([]);
    const stamp = box.dump.split('/db-').at(-1)!.split('.dump')[0]!;
    const original = join(box.backups, `journal-${stamp}.jsonl`);
    const list = join(box.backups, `files-${stamp}.list`);
    const empty = Buffer.alloc(0);
    await writeFile(original, empty);
    await writeFile(
      list,
      new Codec(empty).encode({
        ...unfinished(stamp, 'local', []),
        kind: 'manifest',
        dump: digest(await readFile(box.dump)),
        journal: digest(empty),
        gone: 0,
      }),
    );
    const at = '2030-01-01T00:00:00Z';
    const erased =
      JSON.stringify({
        id: 'a',
        kind: 'wedding',
        weddingId: 'w',
        requestedAt: at,
        executeAt: at,
        executedAt: at,
      }) + '\n';
    const other = '20990101T000000Z.1';
    const name = `files-${other}.list`;
    const journal = join(box.backups, `journal-${other}.jsonl`);
    await writeFile(journal, erased);
    await writeFile(join(box.backups, name), 'damaged');
    const env = {
      REAL_JOURNALS: '1',
      RESTORE_DB: 'drill',
      BACKUP_FILES_DIR: join(box.backups, 'files'),
    };
    const selected = await box.restore(env, [journal]);
    expect(selected.ok).toBe(false);
    expect(selected.output).toContain(name);
    expect(selected.output).not.toContain('Move only');
    const refused = await box.restore(env, [original]);
    expect(refused.ok).toBe(false);
    expect(refused.output).toContain(name);
    expect(refused.output).toContain(
      `Move only the named list out of its folder and leave journal-${other}.jsonl`,
    );
    await rename(join(box.backups, name), join(box.root, name));
    await writeFile(journal, erased + '{');
    const damaged = await box.restore(env, [original]);
    expect(damaged.ok).toBe(false);
    expect(damaged.output).toContain(`Download journal-${other}.jsonl again`);
    expect((await box.calls()).join(' ')).not.toMatch(/ stop |CREATE DATABASE/);
    await writeFile(journal, erased);
    const restored = await box.restore(env, [original]);
    expect(restored.ok, restored.output).toBe(true);
    expect(await readFile(join(box.root, 'replayed'), 'utf8')).toBe(erased);
    await writeFile(list, 'damaged');
    const badDump = await box.restore(env, [journal]);
    expect(badDump.ok).toBe(false);
    expect(badDump.output).toContain(`files-${stamp}.list`);
    expect(badDump.output).not.toContain('Move only');
  });

  it.each([false, true])(
    'joins confirmed journals across clock rollback (legacy %s)',
    async (legacy) => {
      const box = await journals();
      if (legacy) await rm(box.list);
      const early = await box.add('20000101T000000Z', 'erased before rollback');
      const { journal } = await box.add('20990101T000000Z', '', legacy ? box.root : box.backups);
      if (legacy) await box.add('20990102T000000Z', 'after selected', box.root);
      await writeFile(join(box.backups, 'journal-20010101T000000Z.jsonl'), 'unconfirmed');
      const result = legacy
        ? await box.restore({ RESTORE_DB: 'drill', REPLACE: early.journal }, [
            '--without-files',
            journal,
          ])
        : await box.restore({ REPLACE: early.journal });
      expect(result.ok, result.output).toBe(true);
      const replay = await readFile(join(box.root, 'replayed'), 'utf8');
      expect(replay).toContain('erased before rollback');
      expect(replay).toContain(box.first);
      if (legacy) expect(replay).toContain('after selected');
      expect(replay).toContain('unconfirmed');
      expect(replay).not.toContain('replacement');
      expect(result.output).toContain('Joined ' + (legacy ? 5 : 4) + ' deletion journals');
      expect(result.output).not.toMatch(/warning:.*skipped.*manifest/);
      expect(
        (await box.calls()).filter((c) => c.includes('files.cli.js check --journals')),
      ).toHaveLength(1);
    },
  );

  it.each([true, false])(
    'requires a journal for each list in either directory (encrypted %s)',
    async (encrypted) => {
      const box = await journals();
      const selected = await box.add('20990101T000000Z', '', box.root);
      const stamp = '20010101T000000Z.1';
      const folder = encrypted ? box.backups : box.root;
      const other = await box.add(stamp, 'erased', folder);
      await rm(other.journal);
      if (!encrypted) {
        await writeFile(other.manifest.slice(0, -4), await readFile(other.manifest));
        await rm(other.manifest);
      }
      const refused = await box.restore({}, [selected.journal, '--yes']);
      expect(refused.ok).toBe(false);
      expect(refused.output).toContain('Download journal-' + stamp + '.jsonl');
      expect((await box.calls()).join(' ')).not.toMatch(/ stop |CREATE DATABASE/);
      await writeFile(
        join(encrypted ? box.root : box.backups, 'journal-' + stamp + '.jsonl'),
        'erased',
      );
      const result = await box.restore({ RESTORE_DB: 'drill' }, [selected.journal]);
      expect(result.ok, result.output).toBe(true);
      expect(await readFile(join(box.root, 'replayed'), 'utf8')).toContain('erased');
    },
  );

  it('checks the named replacement for a missing original against the dump list', async () => {
    const box = await journals();
    const named = join(box.root, box.original.split('/').at(-1)!);
    await rm(box.original);
    await writeFile(named, 'wrong');
    expect((await box.restore({}, [named, '--yes'])).ok).toBe(false);
    expect((await box.calls()).join(' ')).not.toMatch(/ stop |CREATE DATABASE/);
    await writeFile(named, box.first);
    const result = await box.restore({ RESTORE_DB: 'drill' }, [named]);
    expect(result.ok, result.output).toBe(true);
    expect(result.output).not.toContain('could not be verified');
  });

  it.each([false, true])(
    'refuses an oversized unselected journal before recovery (listed %s)',
    async (listed) => {
      const box = await journals();
      const stamp = listed ? '20990101T000000Z' : '20010101T000000Z';
      const other = await box.add(stamp, '', listed ? box.root : box.backups);
      if (!listed) await rm(other.manifest);
      await truncate(other.journal, MAX_JOURNAL_BYTES + 1);
      const args = listed
        ? [(await box.add('20980101T000000Z', box.first, box.root)).journal, '--yes']
        : ['--yes'];
      const result = await box.restore({}, args);
      expect(result.ok).toBe(false);
      expect(result.output).toContain(
        'journal-' + stamp + '.jsonl is too large for this release (limit 16 MiB)',
      );
      expect(result.output).not.toContain(box.root);
      expect((await box.calls()).join(' ')).not.toMatch(
        / stop |CREATE DATABASE|files.cli.js recover/,
      );
    },
  );

  it('refuses an oversized live export and restarts without importing', async () => {
    const box = await journals();
    const result = await box.restore({ JOURNAL_BYTES: String(MAX_JOURNAL_BYTES + 1) });
    expect(result.ok).toBe(false);
    expect(result.output).toContain('live journal/deletions.jsonl is too large for this release');
    expect((await box.calls()).join(' ')).not.toMatch(/journal.cli.js import|RENAME TO/);
    expect(await box.world()).toEqual(untouched);
  });

  it('refuses an oversized live union even when both inputs fit', async () => {
    const box = await journals();
    const result = await box.restore({ JOURNAL_BYTES: String(MAX_JOURNAL_BYTES) });
    expect(result.ok).toBe(false);
    expect(result.output).toContain('the joined live deletion journal is too large');
    expect((await box.calls()).join(' ')).not.toMatch(/journal.cli.js import|RENAME TO/);
    expect(await box.world()).toEqual(untouched);
  });

  it('names a damaged failed-step journal when its readable erasure would be lost', async () => {
    const box = await journals();
    await rm(box.list);
    await writeFile(box.original, '');
    const at = '2030-01-01T00:00:00Z';
    const done = JSON.stringify({
      id: 'a',
      kind: 'wedding',
      weddingId: 'w',
      requestedAt: at,
      executeAt: at,
      executedAt: at,
    });
    const name = 'journal-20990101T000000Z.jsonl';
    await writeFile(join(box.backups, name), done + '\n{');
    const result = await box.restore({ REAL_JOURNALS: '1' }, [
      box.original,
      '--without-files',
      '--yes',
    ]);
    expect(result.ok).toBe(false);
    expect(result.output).toContain('Download ' + name + ' again');
    expect((await box.calls()).join(' ')).not.toMatch(/ stop |CREATE DATABASE/);
  });

  it('identifies a possible newer journal format before import', async () => {
    const box = await journals();
    await rm(box.list);
    const at = '2030-01-01T00:00:00Z';
    await writeFile(
      box.original,
      JSON.stringify({
        id: 'a',
        kind: 'wedding',
        weddingId: 'w',
        requestedAt: at,
        executeAt: at,
        executedAt: at,
        futureField: null,
      }),
    );
    const result = await box.restore({ REAL_JOURNALS: '1' }, ['--without-files', '--yes']);
    expect(result.ok).toBe(false);
    expect(result.output).toContain('newer release');
    expect((await box.calls()).join(' ')).not.toMatch(/ stop |CREATE DATABASE/);
  });

  it('joins a failed-step journal, skips only unreadable neighbours and refuses an incomplete selection', async () => {
    const box = await journals();
    await rm(box.list);
    const at = '2030-01-01T00:00:00Z';
    const done =
      JSON.stringify({
        id: 'a',
        kind: 'wedding',
        weddingId: 'w',
        requestedAt: at,
        executeAt: at,
        executedAt: at,
      }) + '\n';
    await writeFile(box.original, '');
    const failed = join(box.root, 'journal-20980101T000000Z.jsonl');
    const selected = join(box.root, 'journal-20990101T000000Z.jsonl');
    await writeFile(failed, done);
    await writeFile(selected, '');
    const env = { REAL_JOURNALS: '1', RESTORE_DB: 'drill' };
    const args = ['--without-files', selected];
    expect((await box.restore(env, args)).ok).toBe(false);
    await writeFile(selected, 'broken');
    expect((await box.restore(env, args)).ok).toBe(false);
    expect((await box.calls()).join(' ')).not.toContain('CREATE DATABASE');
    await writeFile(selected, done);
    await writeFile(join(box.backups, 'journal-20010101T000000Z.jsonl'), 'broken');
    const result = await box.restore(env, args);
    expect(result.ok, result.output).toBe(true);
    expect(result.output).toMatch(/warning:.*skipped.*manifest/);
    expect(result.output).toContain('Joined 3 deletion journals');
    expect(await readFile(join(box.root, 'replayed'), 'utf8')).toBe(done);
  });

  it('passes the live snapshot and the later export to import and removes the private inputs', async () => {
    const box = await journals();
    await rm(box.list);
    await writeFile(box.original, '');
    const temp = join(box.root, 'private');
    await mkdir(temp);
    const at = '2030-01-01T00:00:00Z';
    const request = {
      kind: 'wedding',
      weddingId: 'w',
      requestedAt: at,
      executeAt: at,
      executedAt: at,
    };
    const first = JSON.stringify({ ...request, id: 'a' });
    const second = JSON.stringify({ ...request, id: 'b' });
    let reads = 0;
    const server = createServer((req, res) => {
      if (req.url!.includes('list-type'))
        res.end('<ListBucketResult><IsTruncated>false</IsTruncated></ListBucketResult>');
      else res.end((reads++ ? second : first) + '\n');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const result = await box.restore(
        {
          TMPDIR: temp,
          REAL_JOURNALS: '1',
          PROBE_STORAGE: '1',
          STORAGE_DRIVER: 's3',
          S3_ENDPOINT: 'http://127.0.0.1:' + (server.address() as AddressInfo).port,
          S3_BUCKET: 'live',
          S3_ACCESS_KEY_ID: 'test',
          S3_SECRET_ACCESS_KEY: 'test',
          LIVE_JOURNAL: second,
        },
        ['--yes', '--without-files'],
      );
      expect(result.ok, result.output).toBe(true);
      expect(reads).toBe(2);
      expect(await readFile(join(box.root, 'replayed'), 'utf8')).toBe(first + '\n' + second + '\n');
      expect((await readdir(temp)).filter((name) => name.startsWith('tmp.'))).toEqual([]);
    } finally {
      server.closeAllConnections();
      server.close();
    }
  });

  it.each(['identity', 'outcome'])(
    'rolls back a live journal %s conflict before import',
    async (conflict) => {
      const box = await journals();
      await rm(box.list);
      const at = '2030-01-01T00:00:00Z';
      const request = { id: 'a', kind: 'wedding', weddingId: 'w', requestedAt: at, executeAt: at };
      const done = { ...request, executedAt: at };
      await writeFile(box.original, JSON.stringify(done));
      const live =
        conflict === 'identity' ? { ...done, weddingId: 'other' } : { ...request, cancelledAt: at };
      const result = await box.restore({ REAL_JOURNALS: '1', LIVE_JOURNAL: JSON.stringify(live) }, [
        '--yes',
        '--without-files',
      ]);
      expect(result.ok).toBe(false);
      expect(result.output).toContain('live deletion journal could not be checked');
      const calls = (await box.calls()).join(' ');
      expect(calls).toMatch(/stop web api worker .*check --live .*up -d --wait/);
      expect(calls).not.toMatch(/journal.cli.js import|RENAME TO/);
      expect(await box.world()).toEqual(untouched);
    },
  );

  it('refuses contradictory legacy journals before stop or scratch creation with the real checker', async () => {
    const box = await journals();
    await rm(box.list);
    const at = '2030-01-01T00:00:00Z';
    const request = { id: 'a', kind: 'wedding', weddingId: 'w', requestedAt: at, executeAt: at };
    const done = JSON.stringify({ ...request, executedAt: at }) + '\n';
    const cancelled = JSON.stringify({ ...request, cancelledAt: at }) + '\n';
    const named = join(box.root, 'journal-20990101T000000Z.jsonl');
    await writeFile(box.original, done);
    await writeFile(named, done + cancelled);
    const env = { REAL_JOURNALS: '1' };
    expect((await box.restore(env, ['--without-files', named, '--yes'])).ok).toBe(false);
    await writeFile(named, cancelled);
    const drill = { ...env, RESTORE_DB: 'drill' };
    expect((await box.restore(drill, ['--without-files', named])).ok).toBe(false);
    expect((await box.calls()).join(' ')).not.toMatch(/ stop |CREATE DATABASE/);
    await writeFile(named, done);
    const valid = await box.restore(drill, ['--without-files', named]);
    expect(valid.ok, valid.output).toBe(true);
    expect(await readFile(join(box.root, 'replayed'), 'utf8')).toBe(done);
  });

  it('refuses a damaged neighbour even with a verified selection', async () => {
    const box = await journals();
    const other = await box.add('20010101T000000Z', 'erased');
    await box.add('20990101T000000Z', '');
    await writeFile(other.journal, '');
    const result = await box.restore();
    expect(result.ok).toBe(false);
    expect(result.output).toMatch(/bucket.*another journal.*later erasures/i);
    expect((await box.calls()).join(' ')).not.toMatch(/ stop |CREATE DATABASE/);
  });

  it('refuses the damaged newest journal without falling back, even for an old dump or rehearsal', async () => {
    const box = await journals();
    const data = box.first + 'newer\n';
    await box.add('20990101T000000Z', data);
    const { journal, manifest } = await box.add('20990101T000000Z.1', data);
    await writeFile(journal, '');
    const refused = await box.restore();
    expect(refused.ok).toBe(false);
    expect(refused.output).toMatch(/bucket.*another journal.*later erasures/i);
    await rm(box.list);
    expect((await box.restore({}, ['--yes', '--without-files', journal])).ok).toBe(false);
    await writeFile(journal, data.replace('newer', 'other'));
    expect((await box.restore({ RESTORE_DB: 'drill' }, ['--without-files'])).ok).toBe(false);
    await writeFile(journal, data);
    await writeFile(manifest, 'damaged');
    expect((await box.restore({}, ['--yes', '--without-files'])).ok).toBe(false);
    expect((await box.calls()).join(' ')).not.toMatch(/ stop |CREATE DATABASE/);
    expect(await box.world()).toEqual(untouched);
  });

  it('checks a list next to an explicit journal even when the same-stamp dump has no list beside it', async () => {
    const box = await journals();
    const stamp = box.original.split('journal-').at(-1)!.split('.jsonl')[0]!;
    const other = join(box.root, `journal-${stamp}.jsonl`);
    await writeFile(other, '');
    await writeFile(join(box.root, `files-${stamp}.list.enc`), await readFile(box.list));
    await rm(box.list);
    const result = await box.restore({ RESTORE_DB: 'drill' }, ['--without-files', other]);
    expect(result.ok).toBe(false);
    expect(result.output).toContain('deletion journal check failed');
    expect((await box.calls()).join(' ')).not.toMatch(/ stop |CREATE DATABASE/);
  });

  it('authenticates both journals and replays the chosen one without needing its dump or copies', async () => {
    const box = await journals();
    const { journal } = await box.add('20990101T000000Z', box.first + 'newer\n');
    await writeFile(box.original, 'different');
    expect((await box.restore()).ok).toBe(false);
    await writeFile(box.original, box.first);
    const result = await box.restore({ RESTORE_DB: 'drill' }, [journal]);
    expect(result.ok, result.output).toBe(true);
    expect(result.output).not.toContain('could not be verified');
    expect((await box.calls()).join(' ')).toContain('files.cli.js check --journals --dump');
    expect(await readFile(join(box.root, 'replayed'), 'utf8')).toContain('newer');
  });

  it('requires an unverified journal to include the original and every confirmed journal', async () => {
    const box = await journals();
    const newer = join(box.backups, 'journal-20990101T000000Z.jsonl');
    await writeFile(newer, '');
    expect((await box.restore()).ok).toBe(false);
    await rm(box.list);
    const args = ['--without-files', '--yes'];
    expect((await box.restore({}, args)).ok).toBe(false);
    await box.add('20970101T000000Z', 'middle\n');
    await box.add('20980101T000000Z', 'recent\n');
    await writeFile(newer, box.first + 'recent\n');
    expect((await box.restore({}, args)).ok).toBe(false);
    expect((await box.calls()).join(' ')).not.toMatch(/ stop |CREATE DATABASE/);
    await writeFile(newer, box.first + 'middle\nrecent\n');
    await box.add('20990102T000000Z', 'later\n');
    expect((await box.restore({}, [...args, newer])).ok).toBe(false);
    await writeFile(newer, box.first + 'middle\nrecent\nlater\n');
    const result = await box.restore({}, [...args, newer]);
    expect(result.ok, result.output).toBe(true);
    expect(result.output).toMatch(
      /could not be verified.*download.*files-20990101T000000Z.list.enc/i,
    );
  });

  it.each<Record<string, string>>([
    { FAIL_AT: 'up -d --wait' },
    { KILL_AT: 'files.cli.js restore', KILL_WITH: 'TERM' },
  ])('recovers recorded writes before restart on %j', async (env) => {
    const box = await prepared();
    expect((await box.restore(env)).ok).toBe(false);
    const calls = (await box.calls()).join('\n');
    expect(calls).toMatch(
      /files\.cli\.js restore[\s\S]*ps -aq[\s\S]*files\.cli\.js recover[\s\S]* up /,
    );
    if ('FAIL_AT' in env)
      expect(calls).toMatch(/ALTER DATABASE "wedding_replaced_[\s\S]*files\.cli\.js recover/);
    expect(await box.world()).toEqual(untouched);
    expect(await readdir(join(box.backups, 'files'))).not.toContain('restore.log');
  });

  it.each(['backup', 'restore'])(
    'stops the interrupted writer before recovery at the next %s',
    async (kind) => {
      const box = await prepared();
      expect((await box.restore({ KILL_AT: 'files.cli.js restore', KILL_WITH: 'KILL' })).ok).toBe(
        false,
      );
      const marker = await readFile(join(box.backups, '.restore-run'), 'utf8');
      await writeFile(join(box.root, 'survivor'), marker);
      await writeFile(join(box.root, 'docker.log'), '');
      const result = kind === 'backup' ? await box.run(BACKUP) : await box.restore();
      expect(result.ok, result.output).toBe(true);
      expect((await box.calls()).join('\n')).toMatch(
        /rm -f writer[\s\S]*files\.cli\.js recover[\s\S]*files\.cli\.js (copy|check)/,
      );
    },
  );

  it.each(['FAIL_REVERSE', 'SERVER_DIES'])(
    'defers file recovery until the previous database is back after %s',
    async (fault) => {
      const box = await prepared();
      const result = await box.restore({ FAIL_AT: 'up -d --wait', [fault]: '1' });
      expect(result.ok).toBe(false);
      expect(await box.world()).toMatchObject({ live: 'new', replaced: true, app: 'down' });
      expect(await box.list()).toContain('.restore-run');
      expect(await readFile(join(box.backups, 'files/restore.log'), 'utf8')).toBe('intent');
      expect(
        (await box.calls()).filter((line) => line.includes('files.cli.js recover')),
      ).toHaveLength(1);
      expect(result.output).toMatch(
        /RENAME TO wedding[\s\S]*ENV_FILE=.*backup\.sh[\s\S]*up -d --wait --no-build/,
      );
    },
  );

  it('skips a format-compatible worker without the journal limit before recovery', async () => {
    const box = await prepared();
    await writeFile(join(box.root, 'releases/previous'), 'r1\n');
    const result = await box.restore({ NO_LIMIT: 'r2' });
    expect(result.ok, result.output).toBe(true);
    const calls = (await box.calls()).filter((line) => line.includes('files.cli.js'));
    expect(calls.filter((line) => line.includes('capabilities'))).toHaveLength(2);
    expect(calls[0]).toMatch(/^tag=r2 .*capabilities --restore/);
    expect(calls.slice(1).every((line) => line.startsWith('tag=r1 '))).toBe(true);
  });

  it.each(['restore', 'backup'])(
    'uses the previous local worker for interrupted recovery during %s',
    async (operation) => {
      const box = await prepared();
      await writeFile(join(box.root, 'releases/previous'), 'r1\n');
      await writeFile(join(box.backups, '.restore-run'), 'wedding.script-run=100-200\n');
      await writeFile(join(box.backups, 'files/restore.log'), 'pending');
      const env = { OLD_WORKER: 'r2' };
      const result =
        operation === 'restore' ? await box.restore(env) : await box.run(BACKUP, [], env);
      expect(result.ok, result.output).toBe(true);
      expect(result.output).toContain('Using local worker release r1');
      const calls = await box.calls();
      expect(calls.some((line) => /^tag=r1 .*--pull never .*files.cli.js recover/.test(line))).toBe(
        true,
      );
      expect(
        calls
          .filter((line) => line.startsWith('tag=r1 '))
          .every((line) => line.includes('files.cli.js')),
      ).toBe(true);
      expect(calls.join(' ')).not.toMatch(/ pull | build /);
      expect(await readFile(join(box.root, 'releases/current'), 'utf8')).toBe('r2\n');
      expect(await box.list()).not.toContain('.restore-run');
      if (operation === 'restore') {
        expect(calls.find((line) => line.endsWith('files.cli.js probe --snapshot'))).toMatch(
          /^tag=r1 /,
        );
        expect(calls.find((line) => line.includes('privacy/journal.cli.js export'))).toMatch(
          /^tag=r2 /,
        );
        expect(calls.find((line) => line.endsWith('DATABASE_URL migrate'))).toMatch(/^tag=r2 /);
        expect(calls.find((line) => line.includes(' up -d --wait'))).toMatch(/^tag=r2 /);
        expect(await box.world()).toEqual(restored);
      }
    },
  );

  it('explains how to load a missing worker without deploying over lost files', async () => {
    const box = await prepared();
    await writeFile(join(box.root, 'releases/previous'), 'r3\n');
    const result = await box.restore({ OLD_WORKER: 'r2' });
    expect(result.ok).toBe(false);
    expect(result.output).toMatch(/docker load .*without changing current/);
    expect((await box.calls()).join(' ')).not.toMatch(/ pull | build | stop |CREATE DATABASE/);
    expect(await box.world()).toEqual(untouched);
  });

  it.each(['once', 'always'])(
    'retries writer shutdown when startup failed and the stop probe fails %s',
    async (failure) => {
      const box = await prepared();
      const result = await box.restore({ FAIL_AT: 'up -d --wait', STOP_FAILURE: failure });
      expect(result.ok).toBe(false);
      const calls = (await box.calls()).join(' ').split(' up -d --wait')[1]!;
      expect(calls.match(/ps -aq/g)!.length).toBeGreaterThan(1);
      if (failure === 'once') {
        expect(calls).toContain('ALTER DATABASE "wedding_replaced_');
        expect(await box.world()).toEqual(untouched);
      } else {
        expect(result.output).toMatch(/'wedding' is the restored database.*wedding_replaced_/);
        expect(result.output).toMatch(
          /docker ps -aq --filter label=wedding.script-run=.*docker rm -f/,
        );
        expect(result.output).toMatch(/ALTER DATABASE "wedding_replaced_.*RENAME TO wedding/);
        expect(result.output).toContain('up -d --wait --no-build');
        expect(await box.list()).toContain('.restore-run');
        expect(await box.world()).toMatchObject({ live: 'new', replaced: true, app: 'down' });
      }
    },
  );

  it('keeps the recovery record and refuses another writer if the old one cannot be stopped', async () => {
    const box = await prepared();
    const marker = 'wedding.script-run=100-200\n';
    await writeFile(join(box.backups, '.restore-run'), marker);
    await writeFile(join(box.root, 'survivor'), marker);
    await writeFile(join(box.backups, 'files', 'restore.log'), 'pending');
    const result = await box.restore({ FAIL_AT: 'rm -f writer' });
    expect(result.ok).toBe(false);
    expect((await box.calls()).join(' ')).not.toMatch(
      /files\.cli\.js recover| stop |CREATE DATABASE/,
    );
    expect(await readFile(join(box.backups, 'files', 'restore.log'), 'utf8')).toBe('pending');
  });

  it('rehearses with no live mount, S3 access or recovery even with a pending writer', async () => {
    const box = await prepared();
    await writeFile(join(box.backups, '.restore-run'), 'wedding.script-run=100-200\n');
    await writeFile(join(box.backups, 'files', 'restore.log'), 'pending');
    const result = await box.restore({ RESTORE_DB: 'drill' }, []);
    expect(result.ok, result.output).toBe(true);
    const calls = (await box.calls()).join('\n');
    expect(calls).toMatch(/:ro .*files\.cli\.js restore .*--rehearsal/);
    expect(calls).not.toMatch(/files\.cli\.js recover|100-200| stop |:rw /);
    expect(await readFile(join(box.backups, 'files', 'restore.log'), 'utf8')).toBe('pending');
    const override = await readFile(join(box.root, 'override'), 'utf8');
    expect(override).toContain('mem_limit: 512m');
    expect(override).toContain('type: tmpfs');
    expect(override).toContain("S3_SECRET_ACCESS_KEY: ''");
    const replay = await readFile(join(box.root, 'replay-override'), 'utf8');
    expect(replay).toContain('type: tmpfs');
    expect(replay).toContain("S3_SECRET_ACCESS_KEY: ''");
    expect(replay).not.toContain('mem_limit');
  });

  it('touches nothing live until the dump is restored into a database of its own', async () => {
    const box = await prepared();
    expect(await box.restore()).toMatchObject({ ok: true });
    const calls = await box.calls();
    const at = (text: string) => calls.findIndex((line) => line.includes(text));
    expect(at('pg_restore -U wedding -d wedding_restore_')).toBeGreaterThan(-1);
    expect(at('stop web api worker')).toBeGreaterThan(at('pg_restore -U wedding -d'));
    expect(at('journal.cli.js import')).toBeLessThan(at('RENAME TO "wedding_replaced_'));
    expect(dropsLive(calls)).toEqual([]);
    expect(await box.world()).toEqual(restored);
  });

  it.each(STEPS)('leaves the live database as it was when %s fails', async (_name, step) => {
    const box = await prepared();
    const result = await box.restore({ FAIL_AT: step });
    expect(result.ok).toBe(false);
    expect(result.output).toContain('live database is as it was');
    expect(result.output).toContain('Next:');
    expect(dropsLive(await box.calls())).toEqual([]);
    expect(await box.world()).toEqual(untouched);
  });

  it.each(
    STEPS.flatMap(([name, step]) => [
      [name, step, 'INT'],
      [name, step, 'TERM'],
    ]),
  )('puts things back when interrupted while %s (%s, %s)', async (_name, step, signal) => {
    const box = await prepared();
    const result = await box.restore({ KILL_AT: step, KILL_WITH: signal });
    expect(result.ok).toBe(false);
    expect(result.output).toContain('live database is as it was');
    expect(await box.world()).toEqual(untouched);
  });

  /** A restore with short step limits, and how long it took in milliseconds. */
  async function limited(box: Awaited<ReturnType<typeof prepared>>, env: Record<string, string>) {
    const start = Date.now();
    const result = await box.restore({ RESTORE_STEP_SECONDS: '1', ...env });
    return { ...result, ms: Date.now() - start };
  }

  it.each([
    ['stopping the application', 'stop web api worker', 1],
    ['replaying the deletion journal', 'journal.cli.js import', 1],
    ['saving the live database', 'pg_dump', 8],
    ['putting back files', 'files.cli.js restore', 8],
  ])('ends %s when it hangs and starts the application again', async (name, step, seconds) => {
    const box = await prepared();
    const result = await limited(box, { HANG_AT: step });
    expect(result.ok).toBe(false);
    expect(result.ms).toBeLessThan(20_000);
    expect(result.output).toContain(
      `error: ${name} did not finish within ${seconds} s and was stopped. If it was only slow, raise RESTORE_STEP_SECONDS (now 1)`,
    );
    expect(result.output).toContain(
      'live database is as it was before, the application was started again',
    );
    const calls = await box.calls();
    expect(calls.some((line) => line.endsWith(' rm -f writer'))).toBe(true);
    expect(dropsLive(calls)).toEqual([]);
    expect(await box.world()).toEqual(untouched);
    expect(await box.list()).not.toContain('.restore-run');
  });

  it('lets the server end a swap that hangs and keeps the previous database', async () => {
    const box = await prepared();
    const result = await limited(box, { HANG_AT: 'RENAME TO "wedding_replaced_' });
    expect(result.ok).toBe(false);
    expect(result.output).toContain('error: swapping the databases did not finish within 1 s');
    expect(result.output).toMatch(/list the databases:\n.*SELECT datname FROM pg_database/);
    expect((await box.calls()).join('\n')).toMatch(
      /SET statement_timeout = '60s'; SET lock_timeout = '30s';\n\s*SELECT pg_terminate_backend[\s\S]*RENAME TO "wedding_replaced_/,
    );
    expect(dropsLive(await box.calls())).toEqual([]);
    expect(await box.world()).toEqual(untouched);
  });

  it('leaves a start that hangs to its own wait and puts the previous database back', async () => {
    const box = await prepared();
    const result = await limited(box, { HANG_AT: 'up -d --wait' });
    expect(result.ok).toBe(false);
    expect(result.output).toContain('error: starting the application did not finish within 2 s');
    const starts = (await box.calls()).filter((line) => line.includes(' up -d --wait'));
    expect(starts).toHaveLength(2);
    for (const line of starts) expect(line).toContain(' up -d --wait --wait-timeout 1 --no-build ');
    expect(await box.world()).toEqual(untouched);
  });

  /** A start whose wait returned 0 while a service was not ready. */
  const NOT_READY = [
    ['still starting', 'worker', 'worker starting'],
    ['unhealthy', 'api', 'api unhealthy'],
    ['exited', 'web', 'web exited'],
    ['missing', 'worker', 'worker missing'],
  ] as const;

  it.each(NOT_READY)(
    'puts the previous database back when a service is %s after the wait',
    async (name, service, state) => {
      const box = await prepared();
      const result = await box.restore({ APP_STATE: state });
      expect(result.ok).toBe(false);
      expect(result.output).toContain('the application did not start on the restored database');
      expect(result.output).toContain(`not ready: ${service} (`);
      const limit = 'error: starting the application did not finish within 900 s and was stopped';
      if (name === 'still starting') expect(result.output).toContain(limit);
      else expect(result.output).not.toContain('did not finish within');
      expect(result.output).toContain(
        'live database is as it was before, the application was started again',
      );
      const calls = await box.calls();
      expect(calls.some((line) => /DROP DATABASE.*"wedding_replaced_/.test(line))).toBe(false);
      expect(dropsLive(calls)).toEqual([]);
      expect(await box.world()).toEqual(untouched);
    },
  );

  it('names the limit when Compose itself ends a wait for a service still starting', async () => {
    const box = await prepared();
    const result = await box.restore({ FAIL_AT: 'up -d --wait', APP_STATE: 'worker starting' });
    expect(result.ok).toBe(false);
    expect(result.output).toContain('not ready: worker (running starting)');
    expect(result.output).toContain(
      'error: starting the application did not finish within 900 s and was stopped. If it was only slow, raise RESTORE_STEP_SECONDS (now 900)',
    );
    expect(result.output).toContain('the application was started again');
    expect(await box.world()).toEqual(untouched);
  });

  it.each(NOT_READY)(
    'does not call the application started again when a service is %s after the wait back',
    async (_name, service, state) => {
      const box = await prepared();
      const result = await box.restore({
        FAIL_AT: 'up -d --wait',
        APP_STATE: state,
        APP_LOOK: '2',
      });
      expect(result.ok).toBe(false);
      expect(result.output).toContain(`not ready: ${service} (`);
      expect(result.output).toMatch(
        /the application did not start\.\nNext: .* up -d --wait --no-build --pull never/,
      );
      expect(result.output).not.toContain('was started again');
      expect(await box.world()).toMatchObject({ live: 'old', temporary: false, replaced: false });
    },
  );

  it.each([
    ['on the restored database', { CHECK_HANGS: '1' }, 'the application was started again'],
    [
      'on the way back',
      { FAIL_AT: 'up -d --wait', CHECK_HANGS: '2' },
      'the application did not start.\nNext:',
    ],
  ])('takes a start that Docker does not confirm %s for a failed one', async (_name, env, text) => {
    const box = await prepared();
    const result = await limited(box, env);
    expect(result.ok).toBe(false);
    expect(result.ms).toBeLessThan(20_000);
    expect(result.output).toContain('live database is as it was before');
    expect(result.output).toContain(text);
    expect(await box.world()).toMatchObject({ live: 'old', temporary: false, replaced: false });
  });

  it('lets Ctrl+C reach the question whether the application runs', async () => {
    const box = await prepared();
    const step = 'inspect --format';
    const result = await limited(box, {
      HANG_AT: step,
      KILL_AT: step,
      KILL_WITH: 'INT',
      RESTORE_STEP_SECONDS: '10',
    });
    expect(result.ok).toBe(false);
    expect(result.ms).toBeLessThan(8_000);
    expect(result.output).toContain('Interrupted.');
    expect(result.output).toContain('the application was started again');
    expect(await box.world()).toEqual(untouched);
  });

  it.each([
    ['journal.cli.js import', '3'],
    ['files.cli.js restore', '1'],
  ])('never cuts %s when it is only slow', async (step, seconds) => {
    const box = await prepared();
    const result = await limited(box, { SLOW_AT: step, RESTORE_STEP_SECONDS: seconds });
    expect(result.ok, result.output).toBe(true);
    expect(await box.world()).toEqual(restored);
  });

  it('does not take a worker that ended at once for one that ran out of time', async () => {
    const box = await prepared();
    const result = await limited(box, { FAIL_AT: 'files.cli.js restore', FAIL_CODE: '137' });
    expect(result.ok).toBe(false);
    expect(result.output).toContain('files could not be restored');
    expect(result.output).not.toContain('did not finish within');
    expect(await box.world()).toEqual(untouched);
  });

  it('prints the commands for the writer when Docker does not answer the way back', async () => {
    const box = await prepared();
    const result = await limited(box, { HANG_AT: 'journal.cli.js import', PS_HANGS: '1' });
    expect(result.ok).toBe(false);
    expect(result.ms).toBeLessThan(20_000);
    expect(result.output).toContain(
      'error: replaying the deletion journal did not finish within 1 s',
    );
    expect(result.output).toContain('error: could not stop the restore writer.');
    expect(result.output).toMatch(/docker ps -aq --filter label=wedding.script-run=.*docker rm -f/);
    expect(await box.list()).toContain('.restore-run');
  });

  it('lets Ctrl+C reach a step that runs under its limit', async () => {
    const box = await prepared();
    const step = 'journal.cli.js import';
    const result = await limited(box, {
      HANG_AT: step,
      KILL_AT: step,
      KILL_WITH: 'INT',
      RESTORE_STEP_SECONDS: '10',
    });
    expect(result.ok).toBe(false);
    expect(result.ms).toBeLessThan(8_000);
    expect(result.output).toContain('Interrupted.');
    expect(result.output).not.toContain('did not finish within');
    expect(await box.world()).toEqual(untouched);
  });

  it('names the start when the start of the way back hangs through another Ctrl+C', async () => {
    const box = await prepared();
    const step = 'up -d --wait';
    const result = await limited(box, {
      FAIL_AT: step,
      HANG_AT: step,
      KILL_AT: step,
      KILL_WITH: 'INT',
    });
    expect(result.ok).toBe(false);
    expect(result.output).toMatch(
      /the application did not start\.\nNext: .* up -d --wait --no-build --pull never/,
    );
    expect(result.output).not.toContain('Interrupted.');
    expect(await box.world()).toMatchObject({ live: 'old', temporary: false, replaced: false });
  });

  it.each([...STEPS, ...AFTER])(
    'has a whole database under the live name when killed outright while %s',
    async (_name, step) => {
      const box = await prepared();
      expect((await box.restore({ KILL_AT: step, KILL_WITH: 'KILL' })).ok).toBe(false);
      expect(dropsLive(await box.calls())).toEqual([]);
      expect(['old', 'new']).toContain((await box.world()).live);
    },
  );

  it.each(AFTER)('keeps the restored database when %s fails', async (_name, step) => {
    const box = await prepared();
    const result = await box.restore({ FAIL_AT: step });
    expect(result.output).toContain(step.startsWith('DROP') ? 'DROP DATABASE' : 'reconcile.cli.js');
    expect(await box.world()).toMatchObject({ live: 'new', app: 'up' });
  });

  it.each(['INT', 'TERM'])(
    'keeps the started application when %s arrives during the last step',
    async (signal) => {
      const box = await prepared();
      const result = await box.restore({ KILL_AT: 'reconcile.cli.js', KILL_WITH: signal });
      expect(result.ok).toBe(false);
      expect(result.output).toContain('reconcile.cli.js');
      expect(await box.world()).toEqual(restored);
    },
  );

  it('does not start to fill a database disk that has no room for the copy', async () => {
    const box = await prepared();
    const result = await box.restore({ DB_FREE_KB: '2000' });
    expect([result.ok, result.output.includes('no room')]).toEqual([false, true]);
    expect((await box.calls()).some((line) => line.includes('CREATE DATABASE'))).toBe(false);
    expect(await box.world()).toEqual(untouched);
  });

  it('knows the live database untouched when the server dies before the swap', async () => {
    const box = await prepared();
    const result = await box.restore({ FAIL_AT: 'pg_restore -U wedding -d', SERVER_DIES: '1' });
    expect(result.output).toContain('live database is as it was');
    expect(result.output).toContain('up -d --wait postgres');
  });

  it('stops before the application when the key is wrong', async () => {
    const box = await prepared();
    await writeFile(join(box.root, 'key'), 'another passphrase\n');
    const result = await box.restore();
    expect(result.ok).toBe(false);
    expect(result.output).toContain('BACKUP_KEY_FILE');
    expect((await box.calls()).some((line) => line.includes(' stop '))).toBe(false);
    expect(await box.world()).toEqual(untouched);
  });

  const probe =
    'run --rm --pull never --network bridge --sysctl net.ipv4.tcp_rmem=4096 65536 262144 --entrypoint true wedding-planner-migrate:r2';

  it('stops before anything when the host refuses the network setting of Caddy', async () => {
    const box = await prepared();
    const result = await box.restore({ REFUSE: '1' });
    expect(result.ok).toBe(false);
    expect(result.output).toContain('refuses the network setting of Caddy net.ipv4.tcp_rmem=');
    expect(result.output).toContain('nothing was restored and nothing was stopped');
    const calls = await box.calls();
    expect(calls).toContain('tag=r2 ' + probe);
    expect(calls.some((line) => / stop |CREATE DATABASE|pg_restore/.test(line))).toBe(false);
    expect(await box.world()).toEqual(untouched);
  });

  it('checks the network setting of Caddy with the running release before it stops it', async () => {
    const box = await prepared();
    expect(await box.restore()).toMatchObject({ ok: true });
    const calls = await box.calls();
    const at = (text: string) => calls.findIndex((line) => line.includes(text));
    expect(at(probe)).toBeGreaterThan(-1);
    expect(at(probe)).toBeLessThan(at('files.cli.js check --journals'));
    expect(await box.world()).toEqual(restored);
  });

  it('rehearses on a host that refuses the network setting of Caddy', async () => {
    const box = await prepared();
    const result = await box.restore({ REFUSE: '1', RESTORE_DB: 'drill' }, []);
    expect(result).toMatchObject({ ok: true });
    expect((await box.calls()).some((line) => / config | --sysctl /.test(line))).toBe(false);
    expect(await box.world()).toEqual(untouched);
  });

  it('stops before the application when an encrypted dump is cut short', async () => {
    const box = await prepared();
    const whole = await readFile(box.dump);
    await writeFile(box.dump, whole.subarray(0, whole.length - 5));
    expect((await box.restore()).ok).toBe(false);
    expect(await box.world()).toEqual(untouched);
  });

  it('starts the application, says how to finish and fails when storage refuses deletes', async () => {
    const box = await prepared();
    const result = await box.restore({ FAIL_AT: 'journal.cli.js import', FAIL_CODE: '75' });
    expect(result.ok).toBe(false);
    expect(result.output).toMatch(
      /IMAGE_TAG=r2 .*docker compose .* run .*worker node .*replay\.cli\.js/,
    );
    expect((await box.calls()).join(' ')).toMatch(
      /verify-replay .*files.cli.js restore .*RENAME TO/,
    );
    expect(await box.world()).toEqual(restored);
  });

  it('stops when what was deleted since the dump cannot be written to the journal', async () => {
    const box = await prepared();
    const result = await box.restore({ NOT_SYNCED: '1' });
    expect(result.ok).toBe(false);
    expect(await box.world()).toEqual(untouched);
  });

  it.each(['TABLE_ABSENT', 'TABLE_EMPTY'])(
    'requires a successful storage read even with %s',
    async (proof) => {
      const box = await prepared();
      const result = await box.restore({ FAIL_AT: 'journal.cli.js export', [proof]: 't' });
      expect(result.ok).toBe(false);
      expect(result.output).toContain('Repeat the restore when storage answers');
      expect((await box.calls()).join(' ')).not.toMatch(/journal.cli.js import|RENAME TO/);
      expect(await box.world()).toEqual(untouched);
    },
  );

  it.each(['TABLE_ABSENT', 'TABLE_EMPTY'])(
    'goes on with the stored journal only after proving %s',
    async (proof) => {
      const box = await prepared();
      const result = await box.restore({ NOT_SYNCED: '1', [proof]: 't' });
      expect(result.ok, result.output).toBe(true);
      expect(await box.world()).toEqual(restored);
    },
  );

  it.each(['SELECT to_regclass(', 'FROM public."DeletionRequest"'])(
    'refuses a failed live deletion probe at %s',
    async (step) => {
      const box = await prepared();
      const result = await box.restore({ NOT_SYNCED: '1', FAIL_AT: step, TABLE_EMPTY: 't' });
      expect(result.ok).toBe(false);
      expect(result.output).toMatch(/could not .*live deletion requests/);
      expect((await box.calls()).join(' ')).not.toMatch(/journal.cli.js import|RENAME TO/);
      expect(await box.world()).toEqual(untouched);
    },
  );
});

describe('the rehearsal', () => {
  it('goes on past a directory it cannot search while it looks for unreadable files', async () => {
    const box = await sandbox();
    const tree = join(box.root, 'tree');
    const script = join(tree, 'scripts/backup/rehearsal.sh');
    await mkdir(join(tree, 'scripts/backup'), { recursive: true });
    await writeFile(script, await readFile(fromRoot('scripts/backup/rehearsal.sh')));
    await mkdir(join(tree, 'locked'));
    await box.denyRead(join(tree, 'locked'), true);
    // Whoever runs the test, one of the next checks ends the script: the user or the socket.
    const result = await box.run(script, [], { HOME: box.root, DOCKER_HOST: 'tcp://127.0.0.1:1' });
    expect(result.ok).toBe(false);
    expect(result.output).toMatch(/^FAIL /m);
  });
});

describe('a rehearsal asked for in the settings file', () => {
  const sql = async (box: Awaited<ReturnType<typeof sandbox>>) =>
    (await box.calls()).filter((line) => / stop | up |RENAME|reconcile/.test(line));

  async function prepared(line: string) {
    const box = await sandbox([line]);
    await writeFile(join(box.backups, 'db-x.dump'), 'PGDMP');
    await writeFile(join(box.backups, 'journal-x.jsonl'), '');
    const restore = (args: string[] = [], env: Record<string, string> = {}) =>
      box.run(RESTORE, [join(box.backups, 'db-x.dump'), '--without-files', ...args], env);
    return { ...box, restore };
  }

  it('is honoured as from the environment', async () => {
    const box = await prepared('RESTORE_DB=drill');
    expect(await box.restore()).toMatchObject({ ok: true });
    expect((await box.calls()).some((line) => line.includes('CREATE DATABASE "drill"'))).toBe(true);
    const local = (await box.calls()).filter((line) => line.includes('ALLOW_LOCAL_STORAGE'));
    expect(local).toHaveLength(1);
    expect(local[0]).toContain('-e ALLOW_LOCAL_STORAGE=true');
    expect(local[0]).toContain('-e STORAGE_DRIVER=fs -e STORAGE_DIR=/tmp/replay');
    expect(local[0]).toContain(REPLAY);
    expect(await sql(box)).toEqual([]);
  });

  it.each([
    'RESTORE_DB=drill',
    'RESTORE_DB="drill"',
    "RESTORE_DB='drill'",
    '  RESTORE_DB=drill',
    'export RESTORE_DB=drill',
    'RESTORE_DB = drill',
    'RESTORE_DB=drill\nRESTORE_DB=',
    'RESTORE_DB=wedding',
  ])('never lets the live database be replaced: %j', async (line) => {
    const box = await prepared(line);
    const result = await box.restore(['--yes']);
    expect([result.ok, result.output.includes('RESTORE_DB')]).toEqual([false, true]);
    expect(composeCalls(await box.calls())).toEqual([]);
  });

  it('refuses --yes when it comes from the environment too', async () => {
    const box = await prepared('');
    const result = await box.restore(['--yes'], { RESTORE_DB: 'drill' });
    expect([result.ok, result.output.includes('RESTORE_DB')]).toEqual([false, true]);
    expect(composeCalls(await box.calls())).toEqual([]);
  });

  it.each(['RESTORE_DB=', '# RESTORE_DB=drill', 'RESTORE_DB=""'])(
    'is not asked for by %j',
    async (line) => {
      const box = await prepared(line);
      expect(await box.restore(['--yes'])).toMatchObject({ ok: true });
    },
  );
});

describe('rollback', () => {
  const started = async (box: Awaited<ReturnType<typeof sandbox>>) =>
    (await box.calls()).filter((line) => line.startsWith('tag=r1 ') && line.includes(' up '));

  it.each([
    ['payments are held', { HELD_ROWS: '2' }, '2 held payment'],
    ['the database cannot be asked', { QUERY_FAILS: '1' }, 'cannot tell'],
  ])('refuses a release that cannot read them when %s', async (_case, env, message) => {
    const box = await sandbox();
    const result = await box.run(ROLLBACK, ['r1'], env);
    expect([result.ok, result.output.includes(message)]).toEqual([false, true]);
    expect(await started(box)).toEqual([]);
  });

  it.each([
    ['nothing is held', {}],
    ['the release knows held payments', { HELD_ROWS: '2', KNOWS_HELD: 'r1' }],
  ])('starts the older release when %s', async (_case, env) => {
    const box = await sandbox();
    // The smoke check that follows has no stack to talk to here.
    await box.run(ROLLBACK, ['r1'], env);
    expect(await started(box)).toHaveLength(1);
  });
});
