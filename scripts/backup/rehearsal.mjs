// Linux controller. Keep command output private, including reconciliation and Docker errors.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { basename } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

const [dir, project] = process.argv.slice(2);
assert.match(project, /^wp-drill-[a-f0-9]{16}-(fs|s3)$/);
assert.match(dir, /^(?:\/private)?\/tmp\/wp-drill\.[a-zA-Z0-9]{10}\/(fs|s3)$/);
const driver = basename(dir);
const remote = driver === 's3';
const backups = dir + '/backups';
const file = dir + '/settings';
const read = (path) => readFileSync(path, 'utf8');
const settings = read(file);
const lines = settings.trim().split('\n');
const values = Object.fromEntries(lines.map((line) => line.split('=')));
assert.equal(values.COMPOSE_PROJECT_NAME, project);
assert.equal(values.COMPOSE_EXTRA_FILE, 'docker-compose.test.yml');
assert.equal(values.BACKUP_DIR, backups);
assert.equal(values.RELEASE_DIR, dir + '/releases');
assert.equal(values.STORAGE_DRIVER, driver);
assert.equal(values.IMAGE_PREFIX + '-' + driver, project);
assert.equal(values.BACKUP_S3_BUCKET, remote ? project + '-copies' : undefined);
assert.equal(values.BACKUP_S3_ENDPOINT, remote ? 'http://minio:9000' : undefined);
assert.deepEqual(readdirSync(backups), []);
const record = backups + '/files/restore.log';
const suffix = remote ? '.enc' : '';
const env = { ...process.env, ENV_FILE: file, COMPOSE_PROJECT_NAME: project, TMPDIR: dir };
const stack = ['-f', 'docker-compose.prod.yml', '-f', 'docker-compose.test.yml'];
const base = ['compose', '--env-file', file, '-p', project, ...stack];
const log = dir + '/checks.log';
let step = 'startup';
function begin(name) {
  step = name;
  console.log(driver, name);
  appendFileSync(log, '\n--- ' + name + ' ---\n');
}
function ok(info) {
  console.log('ok', driver, step, info);
}
const check = (actual, expected, reason) => assert.ok(isDeepStrictEqual(actual, expected), reason);

// A Docker query of its own, outside the log: it may fail while a container comes and goes.
async function query(...args) {
  const child = spawn('docker', args, { env, stdio: ['ignore', 'pipe', 'ignore'] });
  let out = '';
  child.stdout.on('data', (data) => (out += data));
  const [status] = await once(child, 'close');
  return status === 0 ? out : null;
}
// Freezes the replay container of this project's restore, so that only the time limit ends its
// client. The container outlives that client: the restore must remove it by its label.
const runs = ['--filter', 'label=wedding.script-run', '--filter'];
async function freeze(child) {
  const filters = [...runs, 'label=com.docker.compose.project=' + project];
  while (child.exitCode === null && child.signalCode === null) {
    const rows = await query('ps', '--no-trunc', ...filters, '--format', '{{.ID}} {{.Command}}');
    const row = rows?.split('\n').find((line) => line.includes('replay.cli.js'));
    if (row && (await query('pause', row.split(' ')[0])) !== null) return true;
  }
  return false;
}

async function execute(cmd, args, { input = '', extra = {}, code = 0, signal, pause } = {}) {
  const start = Date.now();
  const child = spawn(cmd, args, { env: { ...env, ...extra }, timeout: 600000 });
  const frozen = pause && freeze(child);
  let out = '',
    err = '',
    sent = false;
  child.stdout.on('data', (data) => (out += data));
  child.stderr.on('data', (data) => (err += data));
  child.stdin.on('error', () => {});
  child.stdin.end(input);
  // A second intent proves that the first put returned. Signal the actual restore shell,
  // leaving any surviving Compose writer for the release's own recovery path.
  const timer =
    signal &&
    setInterval(() => {
      if (sent || !existsSync(record)) return;
      try {
        if (read(record).split('\n').length >= 3) sent = child.kill(signal);
      } catch (e) {
        if (e.code !== 'ENOENT') throw e;
      }
    }, 2);
  const [status, killed] = await once(child, 'close').finally(() => clearInterval(timer));
  if (cmd.endsWith('/restore.sh')) results.push({ driver, restore: step, ms: Date.now() - start });
  appendFileSync(log, out + err + '\nexit ' + (killed || status) + '\n');
  if (signal) {
    assert.ok(sent, 'missed put-back window');
    assert.ok(!out.includes('Putting the restored database in place'), 'signal after put-back');
  }
  if (pause) assert.ok(await frozen, 'missed replay window');
  if (signal === 'SIGKILL') assert.equal(killed, signal);
  else assert.equal(status, code, 'unexpected exit ' + (killed || status));
  return out + (cmd === 'docker' ? '' : err);
}
const docker = (...args) => execute('docker', args);
const compose = (...args) => docker(...base, ...args);
const up = () => compose('up', '-d', '--wait', '--no-build');
async function seed(command, data, scratch = false) {
  const target = '/app/apps/api/rehearsal-seed.mjs';
  const mount = process.cwd() + '/scripts/backup/rehearsal-seed.mjs:' + target + ':ro';
  const url = 'postgresql://wedding:' + values.POSTGRES_PASSWORD + '@postgres:5432/drill';
  const extra = scratch ? { DATABASE_URL: url } : {};
  const args = [...base, 'run', '--rm', '--no-deps', '-T', '-v', mount];
  if (scratch) args.push('-e', 'DATABASE_URL');
  // Inspect the bucket even while the failure scenario denies access to live storage.
  if (command === 'versions') {
    args.push('-e', 'S3_ACCESS_KEY_ID');
    extra.S3_ACCESS_KEY_ID = values.BACKUP_S3_ACCESS_KEY_ID;
  }
  args.push('worker', 'node', target, command, project);
  appendFileSync(log, 'seed ' + command + '\n');
  const output = await execute('docker', args, { input: JSON.stringify(data), extra });
  return JSON.parse(output.trim().split('\n').at(-1));
}
const pings = [];
const monitor = createServer((request, response) => {
  pings.push(request.url);
  response.end();
});
const names = () => readdirSync(backups).sort();
const dumpNames = () => names().filter((n) => n.startsWith('db-') && n.endsWith('.dump' + suffix));
const manifest = (stamp) => 'files-' + stamp + '.list' + suffix;
const readManifest = (name, stamp) =>
  seed('manifest', {
    key: remote ? read(dir + '/key') : '',
    list: readFileSync(backups + '/' + name).toString('base64'),
    stamp,
  });
const results = [];
// failure: no set is published. warning: the set is published, and the night still reports /fail.
async function backup(label, failure = false, args = [], warning = false) {
  const previous = dumpNames();
  const start = Date.now();
  pings.length = 0;
  const text = await execute('scripts/backup/backup.sh', args, { code: failure ? 1 : 0 });
  const ms = Date.now() - start;
  for (const value of [dir, project, values.POSTGRES_PASSWORD, values.S3_SECRET_ACCESS_KEY].filter(
    Boolean,
  ))
    assert.ok(!text.includes(value), 'private backup output');
  const added = dumpNames().filter((n) => !previous.includes(n));
  assert.equal(added.length, 1, 'expected one new dump');
  const stamp = added[0].split('.dump')[0].slice(3);
  const list = manifest(stamp);
  assert.equal(names().includes(list), !failure, 'manifest publication');
  assert.deepEqual(pings, [failure || warning ? '/backup/fail' : '/backup']);
  if (failure) {
    assert.match(text, /file operation failed/);
    const journal = 'journal-' + stamp + '.jsonl';
    assert.ok(!names().includes(journal));
    if (remote) {
      const uploaded = (await inventory()).map(([key]) => key);
      assert.ok(uploaded.includes(added[0]) && !uploaded.includes(list));
      assert.ok(!uploaded.includes(journal));
    }
    return;
  }
  if (warning) {
    assert.match(text, /restore the newer full set/);
    assert.doesNotMatch(text, /S3 read failed|No backups were pruned/);
  }
  assert.ok(names().includes('journal-' + stamp + '.jsonl'));
  const data = await readManifest(list);
  assert.equal(data.kind, 'manifest');
  assert.equal(data.stamp, stamp);
  assert.equal(data.gone, 0);
  results.push({ driver, backup: label, files: data.count, bytes: data.bytes, ms });
  return {
    stamp,
    entries: data.entries,
    absent: data.absent,
    dump: backups + '/' + added[0],
    text,
  };
}
async function inventory() {
  if (remote) return seed('versions');
  return readdirSync(backups + '/files', { recursive: true })
    .filter((n) => n.includes('/'))
    .sort();
}
async function health() {
  const ids = (await compose('ps', '-q', 'api', 'worker', 'web')).trim().split('\n');
  assert.equal(ids.length, 3);
  const states = await docker('inspect', '--format', '{{.State.Health.Status}}', ...ids);
  assert.equal(states.trim(), 'healthy\nhealthy\nhealthy', 'unhealthy service');
}
async function snapshot() {
  // Ignore pg_dump's random restrict token and physical row ordering.
  const dump = ['pg_dump', '-U', 'wedding', '--data-only', '--inserts', 'wedding'];
  const sql = await compose('exec', '-T', 'postgres', ...dump);
  const rows = sql
    .split('\n')
    .filter((s) => /^(INSERT |SELECT pg_catalog.setval)/.test(s))
    .sort();
  assert.ok(rows.length > 10);
  return {
    db: createHash('sha256').update(rows.join('\n')).digest('hex'),
    files: await seed('hashes'),
    journals: names()
      .filter((n) => n.startsWith('journal-') && n.endsWith('.jsonl'))
      .map((n) => read(backups + '/' + n)),
  };
}
// Only a restore that ends after the stop keeps the live journal it had read, whole and once.
function keptJournal(before, expected) {
  const found = names().filter((n) => n.startsWith('journal-') && !n.endsWith('.jsonl'));
  assert.equal(found.length, expected ? 1 : 0, 'kept live journal');
  if (!expected) return;
  assert.match(found[0], /\.observed$/);
  const sorted = (text) => text.trim().split('\n').sort();
  const path = backups + '/' + found[0];
  check(sorted(read(path)), sorted(before.journals.at(-1)), 'kept live journal is incomplete');
  rmSync(path);
}
async function same(before, newJournal = false, stopped = false) {
  keptJournal(before, stopped);
  const after = await snapshot();
  if (newJournal) check(after.journals.pop(), before.journals.at(-1), 'recovery journal');
  check(after.db, before.db, 'database changed');
  check(after.files, before.files, 'live storage changed');
  check(after.journals, before.journals, 'saved journals changed');
  assert.ok(!existsSync(record) && !existsSync(backups + '/.restore-run'));
}
async function noRoom() {
  // Use a real, small filesystem for the CLI. Never fill a host or Docker disk.
  const override = dir + '/small.yml';
  writeFileSync(
    override,
    'services:\n  worker:\n    tmpfs:\n      - /backup/files:size=1m,mode=1777\n',
  );
  const run = [...base, '-f', override, 'run', '--rm', '-T', '--no-deps'];
  const cli = 'apps/api/dist/modules/backup/files.cli.js';
  const deadline = String(Math.floor(Date.now() / 1000) + 90);
  const args = [...run, 'worker', 'node', cli, 'copy', '20300101T000000Z', deadline, '0'];
  const result = JSON.parse(await execute('docker', args, { input: '0\n', code: 21 }));
  assert.equal(result.count, 0);
  ok('0 writes, exit 21');
}

async function scenario() {
  if (remote) await seed('init');
  await up();
  const ports = new Set();
  for (const target of ['80', '443']) {
    const binding = (await compose('port', 'caddy', target)).trim();
    assert.match(binding, /^127\.0\.0\.1:[1-9]\d*$/);
    ports.add(binding.split(':')[1]);
  }
  assert.equal(ports.size, 2);
  ok('loopback ports ' + [...ports].join(' '));
  await health();
  begin('first backup before uploads');
  check(await seed('hashes'), {}, 'expected no uploads or journal');
  const empty = await backup('empty');
  assert.deepEqual(empty.entries, []);
  const emptyJournal = 'journal-' + empty.stamp + '.jsonl';
  assert.equal(read(backups + '/' + emptyJournal), '');
  const initial = await inventory();
  check(
    remote ? initial.map(([key]) => key) : initial,
    remote ? [basename(empty.dump), manifest(empty.stamp), emptyJournal].sort() : [],
    'empty backup inventory',
  );
  for (const scratch of [true, false]) {
    const report = await execute(
      'scripts/backup/restore.sh',
      scratch ? [empty.dump] : [empty.dump, '--yes'],
      scratch ? { extra: { RESTORE_DB: 'drill' } } : {},
    );
    assert.match(report, /"count":0,"bytes":0,"missing":0,"expired":0/);
    await health();
    check(await seed('hashes'), {}, 'empty restore wrote files');
  }
  ok('0 copies, dump and empty journal, success ping, scratch and live restore');
  begin('first uploads');
  const { retired, deleted } = await seed('seed');
  const original = await seed('hashes');
  assert.equal(Object.keys(original).length, 45);
  ok('2 weddings, 2 guests, 1 studio, 45 objects');
  begin('first backup after uploads');
  const first = await backup('first');
  const selected = Object.fromEntries(
    first.entries.map(({ key, bytes, sha256 }) => [key, { bytes, sha256 }]),
  );
  const filter = (map, keep) => Object.fromEntries(Object.entries(map).filter(([k]) => keep(k)));
  check(
    selected,
    filter(
      original,
      (k) => !k.includes(retired) && !k.includes('/exports/') && !k.endsWith('/pending.pdf'),
    ),
    'backup selection',
  );
  assert.equal(first.entries.length, 33);
  const before = await inventory();
  assert.equal(before.length, initial.length + (remote ? 36 : 33));
  const stored = remote
    ? before.reduce((n, [k, , size]) => n + (k.startsWith('files/') ? size : 0), 0)
    : before.reduce((n, k) => n + statSync(backups + '/files/' + k).size, 0);
  ok(`33 copies, ${stored} bytes, 12 excluded`);
  begin('unchanged backup');
  const current = dir + '/releases/current';
  writeFileSync(current, 'legacy');
  const second = await backup('repeat', false, ['--installing', 'drill']).finally(() =>
    writeFileSync(current, 'drill'),
  );
  assert.match(second.text, /release being installed will back up files/);
  const byKey = (a, b) => a.key.localeCompare(b.key);
  check([...second.entries].sort(byKey), [...first.entries].sort(byKey), 'reused entries');
  const copies = (list) => (remote ? list.filter(([k]) => k.startsWith('files/')) : list);
  check(copies(await inventory()), copies(before), 'physical copies');
  ok('--installing fallback, 0 new copies');
  begin('retention');
  await seed('age');
  ok('7-day refresh, 30-day expiry, 1 shared copy retained');
  begin('disk reserve');
  await noRoom();
  const restore = (options = {}, scratch = false) =>
    execute('scripts/backup/restore.sh', scratch ? [first.dump] : [first.dump, '--yes'], options);
  begin('missing print export');
  await seed('lose-export');
  assert.match(await restore(), /"expired":1/);
  await seed('expired');
  ok('1 job and file expired');
  begin('privacy erasures and newer journal');
  const changed = await seed('change');
  await backup('changed');
  const latest = await backup('confirmed erasures');
  const journal = backups + '/journal-' + latest.stamp + '.jsonl';
  const list = backups + '/' + manifest(latest.stamp);
  const saved = read(journal);
  const entries = saved.trim().split('\n');
  const kinds = entries.map((line) => JSON.parse(line).kind);
  assert.deepEqual(kinds.sort(), ['guest', 'studio', 'wedding']);
  const kept = filter(selected, (k) => k.startsWith('weddings/kept/'));
  const missing = first.entries.filter((e) => e.key.includes(deleted));
  assert.equal(missing.length, 10);
  // On S3 the first journal write also leaves the object that proves conditional writes work.
  assert.equal('journal/conditional-check' in changed, remote);
  assert.equal(Object.keys(filter(changed, (k) => k !== 'journal/conditional-check')).length, 22);
  assert.notEqual(
    changed['weddings/kept/contracts/original.pdf'].sha256,
    original['weddings/kept/contracts/original.pdf'].sha256,
  );
  ok('3 erasures, 10 deleted variants, 10 new');
  if (remote) {
    begin('locked version');
    await seed('hide', missing[0]);
    ok('1 denied deletion, overwrite and delete marker');
  }
  const live = await snapshot();
  begin('replay comparison without a manifest');
  // Isolate this pair so the comparison sees the outcome from the dump at replay time.
  const pair = dir + '/comparison';
  mkdirSync(pair);
  const copy = pair + '/' + basename(latest.dump);
  copyFileSync(latest.dump, copy);
  const request = entries.map((line) => JSON.parse(line)).find((entry) => entry.kind === 'wedding');
  writeFileSync(
    pair + '/' + basename(journal),
    JSON.stringify({ ...request, cancelledAt: request.executedAt, executedAt: null }) + '\n',
  );
  const mismatch = await execute('scripts/backup/restore.sh', [copy, '--without-files'], {
    code: 1,
    extra: { RESTORE_DB: 'drill' },
  });
  assert.match(mismatch, /verified deletion journal.*journal\/deletions.jsonl.*repeat the restore/);
  await health();
  await same(live);
  ok('inconsistent outcomes refused, 0 live changes');
  begin('missing newest journal');
  renameSync(journal, dir + '/saved-journal');
  const refused = await restore({ code: 1 });
  assert.ok(refused.includes('Download ' + basename(journal)));
  assert.doesNotMatch(refused, /Stopping the application/);
  renameSync(dir + '/saved-journal', journal);
  await health();
  await same(live);
  ok('missing journal named, 0 live changes');
  begin('empty newest journal');
  writeFileSync(journal, '');
  for (const withList of [true, false]) {
    if (!withList) renameSync(list, dir + '/list');
    const output = await restore({ code: 1 });
    assert.match(output, /deletion journal check failed before stopping/);
    assert.doesNotMatch(output, /Stopping the application/);
    await health();
  }
  renameSync(dir + '/list', list);
  writeFileSync(journal, saved);
  await same(live);
  ok('refused with and without list, 3 healthy services');
  begin('RESTORE_DB after clock rollback');
  // A confirmed, later stamp from before the erasures. Only the other pairs can restore them.
  const future = '20990101T000000Z';
  const stale = await readManifest(manifest(second.stamp), future);
  const later = backups + '/journal-' + future + '.jsonl';
  writeFileSync(later, read(backups + '/journal-' + second.stamp + '.jsonl'));
  writeFileSync(backups + '/' + manifest(future), Buffer.from(stale, 'base64'));
  const report = await restore({ extra: { RESTORE_DB: 'drill' } }, true);
  assert.match(report, /"count":21,"bytes":\d+,"missing":0,"expired":0/);
  assert.match(report, /Joined 6 deletion journals/);
  renameSync(later, dir + '/stale');
  renameSync(backups + '/' + manifest(future), dir + '/stale-list');
  await seed('restored', undefined, true);
  await same(live);
  ok('6 journals joined, 3 erasures, 21 verified, 0 live changes');
  if (!remote) {
    const path = backups + '/' + missing.at(-1).copy;
    for (const mode of ['missing', 'damaged']) {
      begin(mode + ' local copy');
      const data = readFileSync(path);
      if (mode === 'damaged') writeFileSync(path, Buffer.alloc(data.length));
      else {
        renameSync(path, dir + '/saved');
        // Exercise recovery and preflight after a rollback without starting the legacy images.
        writeFileSync(dir + '/releases/previous', 'drill');
        writeFileSync(current, 'legacy');
      }
      const output = await restore({ code: 1 }).finally(() => {
        if (mode === 'missing') {
          assert.equal(read(current), 'legacy');
          writeFileSync(current, 'drill');
          renameSync(dir + '/releases/previous', dir + '/saved-previous');
        }
      });
      if (mode === 'missing') assert.match(output, /Using local worker release drill/);
      assert.ok(
        output.includes(
          mode === 'missing' ? 'file check failed before stopping' : 'files could not be restored',
        ),
      );
      if (mode === 'damaged') writeFileSync(path, data);
      else renameSync(dir + '/saved', path);
      await health();
      await same(live, false, mode === 'damaged');
      ok('1 refusal, 3 healthy services');
    }
  }
  for (const signal of ['SIGTERM', 'SIGKILL']) {
    begin(signal + ' during put-back');
    const output = await restore({ signal, code: 143 });
    if (signal === 'SIGKILL') {
      assert.ok(existsSync(record));
      assert.match((await backup('recovery')).text, /"removed":[1-9]/);
    } else assert.match(output, /Terminated/);
    await same(live, signal === 'SIGKILL', signal === 'SIGTERM');
    ok('previous database, 0 stray files');
  }
  begin('replay that hangs');
  const hung = await restore({ pause: true, code: 1, extra: { RESTORE_STEP_SECONDS: '120' } });
  assert.match(
    hung,
    /replaying the deletion journal did not finish within 120 s .*RESTORE_STEP_SECONDS/,
  );
  assert.match(hung, /live database is as it was before, the application was started again/);
  await health();
  // The backup after SIGKILL left one more journal.
  await same(live, true, true);
  check(
    await query('ps', '-aq', ...runs, 'label=com.docker.compose.project=' + project),
    '',
    'run left',
  );
  ok('stopped at the limit, previous database, 0 containers of the run');
  begin('live restore after recovery');
  assert.match(await restore(), /"count":10,"bytes":\d+,"missing":0/);
  await health();
  check(await seed('restored'), { ...kept, ...changed }, 'live restore hashes');
  ok('10 recovered, 22 untouched');
  begin('empty storage');
  await seed('empty');
  assert.match(await restore(), /"count":21,"bytes":\d+,"missing":0/);
  await health();
  const recovered = await seed('restored');
  check(
    filter(recovered, (k) => !k.startsWith('journal/')),
    kept,
    'empty restore hashes',
  );
  ok('21 recovered, 3 erasures replayed');
  begin('missing required AVIF');
  const gap = await seed('gap');
  const carried = await backup('gap', false, [], true).finally(() => seed('fill', gap));
  assert.equal(carried.absent, undefined);
  const earlier = first.entries.find((e) => e.key === gap.key);
  check(
    carried.entries.find((e) => e.key === gap.key),
    earlier,
    'earlier copy kept',
  );
  assert.ok(carried.text.includes('Missing live file, kept its earlier copy: ' + gap.key));
  ok('exit 0, 1 whole manifest, earlier copy kept, key named, /fail received');
  begin('required AVIF never copied');
  const { key: lost } = await seed('fresh');
  const lacking = await backup('lacking', false, [], true);
  check(lacking.absent, [lost], 'absent key');
  assert.ok(lacking.text.includes('Absent from live storage: ' + lost));
  const scratch = { extra: { RESTORE_DB: 'drill' } };
  const without = await execute('scripts/backup/restore.sh', [lacking.dump], {
    ...scratch,
    code: 1,
  });
  assert.ok(without.includes('Absent from live storage: ' + lost));
  assert.match(without, /Add --allow-missing-files/);
  assert.doesNotMatch(without, /Stopping the application/);
  const allowed = await execute(
    'scripts/backup/restore.sh',
    [lacking.dump, '--allow-missing-files'],
    scratch,
  );
  assert.match(allowed, /"absent":1/);
  await health();
  await seed('remove-fresh');
  const settled = await backup('settled');
  assert.equal(settled.absent, undefined);
  ok(
    '1 absent key named, restore refused without the flag, "absent":1 with it, whole after removal',
  );
  begin('unreadable storage');
  const access = (mode) => compose('exec', '-T', '-u', '0', 'api', 'chmod', mode, '/data/storage');
  try {
    if (remote)
      writeFileSync(file, settings.replace(/^S3_ACCESS_KEY_ID=.*$/m, 'S3_ACCESS_KEY_ID=invalid'));
    else await access('000');
    await backup('failure', true);
    const refusal = await restore({ code: 1 });
    assert.match(refusal, /journal\/deletions.jsonl/);
    assert.doesNotMatch(refusal, /Stopping the application/);
    await health();
  } finally {
    if (remote) writeFileSync(file, settings);
    else await access('755');
  }
  ok('1 dump, 0 manifests, /fail received, live restore refused before stop');
}

try {
  monitor.listen(0, '127.0.0.1');
  await once(monitor, 'listening');
  env.BACKUP_PING_URL = 'http://127.0.0.1:' + monitor.address().port + '/backup';
  await scenario();
} catch (error) {
  appendFileSync(log, error.stack + '\n');
  const line = error.stack.match(/rehearsal\.mjs:\d+/)?.[0];
  const code = error.message.match(/^unexpected exit (?:\d+|SIG[A-Z]+)/)?.[0];
  // Our own reasons are fixed texts. A generated message would show the compared data.
  const reason = error.generatedMessage === false ? error.message : (code ?? error.name);
  console.error('FAIL', driver, step, reason, line, 'see checks.log with --keep');
  process.exitCode = 1;
} finally {
  monitor.close();
  console.table(results);
}
