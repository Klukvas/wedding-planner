/** The backup, restore and rollback scripts against a stand-in for Docker that records what it was asked. */
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { fromRoot } from '@wp/config/paths';
import { afterEach, describe, expect, it } from 'vitest';
import { RULES } from './script-fixtures.js';

const DOCKER = `#!/usr/bin/env bash
echo "tag=\${IMAGE_TAG:-unset} $*" >>"$DOCKER_LOG"
state=$(dirname "$DOCKER_LOG")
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
# The named step fails, once, without having done anything.
if [ -n "\${FAIL_AT:-}" ] && [[ "$*" == *$FAIL_AT* ]] && [ ! -e "$state/failed" ]; then
  touch "$state/failed"
  cat >/dev/null
  exit "\${FAIL_CODE:-1}"
fi
[ -z "\${SERVER_DIES:-}" ] || [ ! -e "$state/failed" ] || [[ "$*" != *psql* ]] || exit 2
# As on a host that refuses Caddy's network setting: the throwaway container and every start fail.
if [ -n "\${REFUSE:-}" ] && [[ "$*" == *' --sysctl '* || "$*" == *' up '* ]]; then
  echo 'docker: Error response from daemon: open /proc/sys/net/ipv4/tcp_rmem: no such file or directory' >&2
  exit 125
fi
# What the live database name holds, and whether the application runs.
case "$*" in
  *'RENAME TO "wedding_replaced_'*) echo new >"$state/live"; touch "$state/replaced"; rm "$state/temporary" ;;
  *'ALTER DATABASE "wedding_replaced_'*) echo old >"$state/live"; rm "$state/replaced"; touch "$state/temporary" ;;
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
  *' df -Pk '*) printf 'Filesystem\\nx 1 1 %s 1%% /data\\n' "\${DB_FREE_KB:-99999999}" ;;
  *'psql'*) [ -z "\${QUERY_FAILS:-}" ] && echo "\${HELD_ROWS:-0}" ;;
  *'pg_dump'*) [ -z "\${DUMP_FAILS:-}" ] && echo 'PGDMP secret-row' ;;
  *'pg_restore'* | *'journal.cli.js import'* | *'replay.cli.js check'*) cat >/dev/null ;;
  *'journal.cli.js export'*)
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
  return { root, backups: backups!, run, calls, world, list: () => readdir(backups!) };
}

const ROLLBACK = 'scripts/deploy/rollback.sh';
const composeCalls = (calls: string[]) => calls.filter((line) => line.includes(' compose '));
const BACKUP = 'scripts/backup/backup.sh';
/** The @form matcher of deploy/Caddyfile. */
const PAGE_FORM = /^(?:application\/x-www-form-urlencoded|multipart\/form-data)\s*(?:;|$)/i;
const RESTORE = 'scripts/backup/restore.sh';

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
      await writeFile(join(box.backups, name), 'copy');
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
    expect(calls.filter((call) => call.includes(' s3 cp '))).toHaveLength(2);
    expect(calls.filter((call) => call.includes(' -e DATABASE_URL '))).toHaveLength(3);
    const args = await readFile(join(box.root, 'docker.log.args'), 'utf8');
    for (const marker of [password, ping, id, key]) {
      expect((args + calls.join(' ') + backup.output + restore.output).includes(marker!)).toBe(
        false,
      );
    }
  });

  it('rejects a stale journal even when the exporter exits successfully', async () => {
    const box = await sandbox(['BACKUP_KEY_FILE=$ROOT/key', 'BACKUP_S3_BUCKET=copies']);
    const result = await box.run(BACKUP, [], { NOT_SYNCED: '1' });
    expect(result.ok).toBe(false);
    expect(result.output).toContain('journal');
    expect((await box.calls()).join(' ')).not.toContain('aws-cli');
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
  ['checking the journal', 'replay.cli.js check'],
  ['creating the temporary database', 'CREATE DATABASE'],
  ['restoring the dump', 'pg_restore -U wedding -d'],
  ['looking at what was restored', '_prisma_migrations'],
  ['migrating the copy', '-e DATABASE_URL migrate'],
  ['stopping the application', 'stop web api worker'],
  ['reading the current journal', 'journal.cli.js export'],
  ['taking the safety copy', 'pg_dump'],
  ['reading the safety copy back', 'pg_restore -f /dev/null'],
  ['replaying the journal', 'journal.cli.js import'],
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
    expect(at(probe)).toBeLessThan(at('replay.cli.js check'));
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
    expect(await box.world()).toEqual(restored);
  });

  it('stops when what was deleted since the dump cannot be written to the journal', async () => {
    const box = await prepared();
    const result = await box.restore({ NOT_SYNCED: '1' });
    expect(result.ok).toBe(false);
    expect(await box.world()).toEqual(untouched);
  });

  it('goes on with the stored journal when the live database has lost its requests', async () => {
    const box = await prepared();
    const result = await box.restore({ NOT_SYNCED: '1', FAIL_AT: 'FROM "DeletionRequest"' });
    expect(result).toMatchObject({ ok: true });
    expect(await box.world()).toEqual(restored);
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
      box.run(RESTORE, [join(box.backups, 'db-x.dump'), ...args], env);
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
    expect(local[0]).toContain('journal.cli.js import');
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
