/** The backup, restore and rollback scripts against a stand-in for Docker that records what it was asked. */
import { execFile } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { fromRoot } from '@wp/config/paths';
import { afterEach, describe, expect, it } from 'vitest';

const DOCKER = `#!/usr/bin/env bash
echo "tag=\${IMAGE_TAG:-unset} $*" >>"$DOCKER_LOG"
case "$*" in
  'image inspect '*) [[ " $IMAGES " == *" \${3##*:} "* ]] ;;
  'run --rm --entrypoint test '*) [[ " \${KNOWS_HELD:-} " == *" \${5##*:} "* ]] ;;
  *'psql'*) [ -z "\${QUERY_FAILS:-}" ] && echo "\${HELD_ROWS:-0}" ;;
  *'pg_dump'*) [ -z "\${DUMP_FAILS:-}" ] && echo 'PGDMP secret-row' ;;
  *'pg_restore'* | *'journal.cli.js import'*) cat >/dev/null ;;
  *'journal.cli.js export'*) echo '' ;;
  *'reconcile.cli.js'*) [ -z "\${RECONCILE_FAILS:-}" ] ;;
esac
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
    [`RELEASE_DIR=${state}`, `BACKUP_DIR=${backups}`, 'POSTGRES_PASSWORD=pw', ...settings]
      .join('\n')
      .replaceAll('$ROOT', root),
  );
  const log = join(root, 'docker.log');
  await writeFile(log, '');
  const run = async (script: string, args: string[] = [], env: Record<string, string> = {}) => {
    try {
      const { stdout } = await promisify(execFile)('bash', [fromRoot(script), ...args], {
        env: {
          PATH: `${bin}:${process.env.PATH}`,
          ENV_FILE: envFile,
          DOCKER_LOG: log,
          IMAGES: 'r1 r2',
          ...env,
        },
      });
      return { ok: true, output: stdout };
    } catch (error) {
      return { ok: false, output: (error as { stderr: string }).stderr };
    }
  };
  const calls = async () => (await readFile(log, 'utf8')).split('\n').filter(Boolean);
  return { root, backups: backups!, run, calls, list: () => readdir(backups!) };
}

const ROLLBACK = 'scripts/deploy/rollback.sh';
const composeCalls = (calls: string[]) => calls.filter((line) => line.includes(' compose '));
const BACKUP = 'scripts/backup/backup.sh';
const RESTORE = 'scripts/backup/restore.sh';

describe('backup and restore', () => {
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

  it('restore without building, and keeps the replaced database encrypted', async () => {
    const box = await sandbox(['BACKUP_KEY_FILE=$ROOT/key']);
    await box.run(BACKUP);
    const dump = (await box.list()).find((name) => name.startsWith('db-'))!;
    const result = await box.run(RESTORE, [join(box.backups, dump), '--yes']);
    expect(result).toMatchObject({ ok: true });
    const calls = composeCalls(await box.calls());
    expect(calls.filter((line) => !line.startsWith('tag=r2 '))).toEqual([]);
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
    expect(live.reconcile).toBeGreaterThan(live.replay);
    expect(live.up).toBeGreaterThan(live.reconcile);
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

  it('refuses to upload a plain dump', async () => {
    const box = await sandbox(['BACKUP_S3_BUCKET=copies']);
    const result = await box.run(BACKUP);
    expect([result.ok, result.output.includes('BACKUP_KEY_FILE')]).toEqual([false, true]);
    expect((await box.calls()).some((line) => line.includes('aws-cli'))).toBe(false);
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
    server.close();
    expect(failed.ok).toBe(false);
    expect(seen).toEqual(['/ping', '/ping/fail']);
    expect((await box.list()).filter((name) => name.endsWith('.partial'))).toEqual([]);
  });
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
