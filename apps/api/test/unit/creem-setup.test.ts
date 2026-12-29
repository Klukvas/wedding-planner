import { existsSync } from 'node:fs';
import { readFile, rm, stat } from 'node:fs/promises';
import { fromRoot } from '@wp/config/paths';
import { afterEach, describe, expect, it } from 'vitest';
import { creemServer, productNames, settingsFile } from './creem-setup-fixtures.js';

const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

type Box = Awaited<ReturnType<typeof creemServer>>;
const recreate = 'up -d --wait --no-build --pull never --no-deps --force-recreate api worker';
const restored = 'The previous settings are back';
const failed = 'ERROR: restoring the previous settings failed. Check the server immediately.';
const ups = (calls: string) => calls.split('\n').filter((call) => call.includes(' ' + recreate));
const mode = async (box: Box, name: string) => (await stat(box.path(name))).mode & 0o777;
const restoreLog = /^\.env\.production\.creem-restore-\d{8}T\d{6}Z\.\w{8}$/;
const restoreLogs = async (box: Box) => (await box.files()).filter((name) => restoreLog.test(name));

// After a hang-up the script outlives its terminal: wait for the result line in its log.
async function settled(box: Box) {
  for (let i = 0; i < 150; i++) {
    const [log] = await restoreLogs(box);
    if (log && /^(The previous settings are back|ERROR: )/m.test(await box.read(log))) return log;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('the restore left no result in its log');
}

// The output followed by every restore log, for the secret check.
async function withLogs(box: Box, output: string) {
  for (const name of await restoreLogs(box)) output += await box.read(name);
  return output;
}

// Nothing secret may reach the screen, the command lines or the logs of the tools.
async function expectNoSecrets(box: Box, output: string) {
  const seen = output + (await box.read('calls')) + (await box.read('argv'));
  const checked = existsSync(box.path('checked')) ? await box.read('checked') : '';
  for (const secret of box.secrets) expect(seen + checked).not.toContain(secret);
}

async function expectUnchanged(box: Box) {
  expect((await box.settings()).equals(box.original)).toBe(true);
  expect(await box.files()).toEqual([settingsFile]);
  expect(ups(await box.read('calls'))).toEqual([]);
}

async function expectSwitched(box: Box, base: string) {
  const settings = await box.read(settingsFile);
  const lines = settings.trimEnd().split('\n');
  const kept = box.original
    .toString()
    .trimEnd()
    .split('\n')
    .filter((line) => !/^(PAYMENTS_DRIVER|CREEM_[A-Z_]+)=/.test(line));
  expect(lines).toEqual([
    ...kept,
    'PAYMENTS_DRIVER=creem',
    'CREEM_API_BASE=' + base,
    'CREEM_API_KEY=' + box.key,
    'CREEM_WEBHOOK_SECRET=' + box.secret,
    ...productNames.map((name, i) => name + '=' + box.ids[i]),
  ]);
  const files = await box.files();
  expect(files).toHaveLength(2);
  const backup = files.find((name) => name !== settingsFile)!;
  expect(backup).toMatch(/^\.env\.production\.before-creem-\d{8}T\d{6}Z$/);
  expect((await readFile(box.path(backup))).equals(box.original)).toBe(true);
  for (const name of [settingsFile, backup]) expect(await mode(box, name)).toBe(0o600);
  const calls = await box.read('calls');
  expect(calls).toMatch(/^checked \.env\.creem\.\w{8}$/m);
  expect(ups(calls)).toHaveLength(1);
  // Recreated with the new settings, then checked from outside.
  expect(calls).toContain('up sees PAYMENTS_DRIVER=creem\nsmoke sees PAYMENTS_DRIVER=creem\n');
  return backup;
}

describe('creem setup', { timeout: 60_000 }, () => {
  it('switches a test stand to test mode, keeping its other settings', async () => {
    const box = await creemServer(dirs, 'test');
    const result = await box.setup();
    expect(result.ok, result.output).toBe(true);
    const backup = await expectSwitched(box, 'https://test-api.creem.io/v1');
    expect(await box.read(settingsFile)).not.toContain('UAH');
    expect(result.output.match(/\[hidden\]/g)).toHaveLength(2);
    expect(result.output).toContain('https://stand.example.com/api/v1/billing/webhooks/creem');
    expect(result.output).toContain('ALLOW_FAKE_PROVIDERS is no longer needed');
    expect(result.output).toContain(backup);
    await expectNoSecrets(box, result.output);

    // Enter keeps the key and the secret that were set up for this mode. Backups are named by the
    // second, so the second run must not start within the same one.
    await new Promise((resolve) => setTimeout(resolve, 1100));
    const again = await box.setup(['', '', ...box.ids]);
    expect(again.ok, again.output).toBe(true);
    expect(await box.read(settingsFile)).toContain('CREEM_API_KEY=' + box.key + '\n');
    expect(await box.read(settingsFile)).toContain('CREEM_WEBHOOK_SECRET=' + box.secret + '\n');
    await expectNoSecrets(box, again.output);
  });

  it('switches production to live mode with settings that pass the production check', async () => {
    const box = await creemServer(dirs, 'production');
    expect(box.original.toString()).toContain('PAYMENTS_DRIVER=off\n');
    const result = await box.setup();
    expect(result.ok, result.output).toBe(true);
    await expectSwitched(box, 'https://api.creem.io/v1');
    expect(result.output).not.toContain('ALLOW_FAKE_PROVIDERS');
    const validate = await box.validate();
    expect(validate.ok, validate.output).toBe(true);
    await expectNoSecrets(box, result.output + validate.output);
  });

  it('checks the current products without changing anything', async () => {
    const box = await creemServer(dirs, 'test');
    expect((await box.setup()).ok).toBe(true);
    const settings = await box.settings();
    const files = await box.files();
    const before = await box.read('calls');
    const check = await box.check();
    expect(check.ok, check.output).toBe(true);
    expect(check.output).toContain('ok CREEM_PRODUCT_COUPLE_FULL_USD_ONCE');
    expect(check.output).not.toContain('[hidden]');
    const calls = (await box.read('calls')).slice(before.length);
    expect(calls).toContain('checked ' + settingsFile + '\n');
    expect(calls).not.toMatch(/ up |--names|^smoke/m);
    expect((await box.settings()).equals(settings)).toBe(true);
    expect(await box.files()).toEqual(files);
    const wrong = await box.check({ WRONG: '1' });
    expect(wrong.ok).toBe(false);
    expect(wrong.output).toContain('FAIL CREEM_PRODUCT_COUPLE_FULL_USD_ONCE: price');
    await expectNoSecrets(box, check.output + wrong.output);
  });

  it('changes nothing when a product does not match', async () => {
    const box = await creemServer(dirs, 'test');
    const result = await box.setup(undefined, { WRONG: '1' });
    expect(result.ok).toBe(false);
    expect(result.output).toContain('FAIL CREEM_PRODUCT_COUPLE_FULL_USD_ONCE: price');
    expect(result.output).toContain('Nothing was changed');
    expect(await box.read('calls')).toMatch(/^checked \.env\.creem\./m);
    await expectUnchanged(box);
    await expectNoSecrets(box, result.output);
  });

  it('refuses the other kind of key', async () => {
    const stand = await creemServer(dirs, 'test');
    const live = 'creem_' + stand.key.slice('creem_test_'.length);
    stand.secrets.push(live);
    const onStand = await stand.setup([live, stand.secret, ...stand.ids]);
    expect(onStand.ok).toBe(false);
    expect(onStand.output).toContain('the test stand takes only a creem_test_ key');
    await expectUnchanged(stand);
    await expectNoSecrets(stand, onStand.output);

    const production = await creemServer(dirs, 'production');
    const test = 'creem_test_' + production.key.slice('creem_'.length);
    production.secrets.push(test);
    const onProduction = await production.setup([test, production.secret, ...production.ids]);
    expect(onProduction.ok).toBe(false);
    expect(onProduction.output).toContain('production takes only a live key');
    await expectUnchanged(production);
    await expectNoSecrets(production, onProduction.output);
  });

  it('puts the previous settings back and recreates the containers when smoke fails', async () => {
    const box = await creemServer(dirs, 'test');
    const result = await box.setup(undefined, { FAIL_SMOKE: '1' });
    expect(result.ok).toBe(false);
    expect(result.output).toContain(restored);
    expect(result.output).not.toContain('ERROR');
    expect((await box.settings()).equals(box.original)).toBe(true);
    const calls = await box.read('calls');
    expect(ups(calls)).toHaveLength(2);
    expect(calls).toMatch(
      /smoke sees PAYMENTS_DRIVER=creem\n(.*\n)*up sees nothing\nsmoke sees nothing\n$/,
    );
    expect((await box.files()).filter((name) => /^\.env\.(creem|restore)\./.test(name))).toEqual(
      [],
    );
    // The terminal still shows where the log is and the result; the log keeps the whole restore.
    const logs = await restoreLogs(box);
    expect(logs).toHaveLength(1);
    expect(await mode(box, logs[0]!)).toBe(0o600);
    expect(result.output).toMatch(
      new RegExp('^Restore log: \\S*' + logs[0]!.replaceAll('.', '\\.'), 'm'),
    );
    const log = await box.read(logs[0]!);
    expect(log).toContain('Restoring the previous settings from');
    expect(log).toContain(restored);
    await expectNoSecrets(box, result.output + log);
  });

  it('prints the ERROR line when putting the settings back fails too', async () => {
    const box = await creemServer(dirs, 'test');
    const result = await box.setup(undefined, { FAIL_SMOKE: '2' });
    expect(result.ok).toBe(false);
    expect(result.output).toContain(failed);
    expect(result.output).not.toContain(restored);
    expect((await box.settings()).equals(box.original)).toBe(true);
    expect(ups(await box.read('calls'))).toHaveLength(2);
    const logs = await restoreLogs(box);
    expect(logs).toHaveLength(1);
    const log = await box.read(logs[0]!);
    expect(log).toContain(failed);
    await expectNoSecrets(box, result.output + log);
  });

  it('restores and recreates after the SSH session drops, leaving the result in the log', async () => {
    const box = await creemServer(dirs, 'test');
    const result = await box.setup(undefined, { STOP: 'up', SIGNAL: 'hangup' });
    expect(result.ok).toBe(false);
    const name = await settled(box);
    const log = await box.read(name);
    expect(log).toContain(restored);
    expect(log).not.toContain('ERROR');
    // remove_runs warned after the hang-up: only a log opened before it keeps the script alive.
    expect(log).toContain(
      'warning: a container of this run is left, remove it: docker rm -f left-run',
    );
    expect(await mode(box, name)).toBe(0o600);
    expect((await box.settings()).equals(box.original)).toBe(true);
    const calls = await box.read('calls');
    expect(ups(calls)).toHaveLength(2);
    expect(calls).toMatch(
      /up sees PAYMENTS_DRIVER=creem\n(.*\n)*up sees nothing\nsmoke sees nothing\n$/,
    );
    await expectNoSecrets(box, result.output + log);
  });

  it.each(['INT', 'TERM'])(
    'puts the previous settings back after %s once they were switched',
    async (signal) => {
      const box = await creemServer(dirs, 'test');
      const result = await box.setup(undefined, { STOP: 'up', SIGNAL: signal });
      expect(result.ok).toBe(false);
      expect(result.output).toContain(restored);
      expect((await box.settings()).equals(box.original)).toBe(true);
      const calls = await box.read('calls');
      expect(ups(calls)).toHaveLength(2);
      expect(calls).toMatch(/up sees nothing\nsmoke sees nothing\n$/);
      await expectNoSecrets(box, await withLogs(box, result.output));
    },
  );

  it.each(['INT', 'TERM', 'HUP'])(
    'still puts the previous settings back when %s comes twice',
    async (signal) => {
      const box = await creemServer(dirs, 'test');
      const result = await box.setup(undefined, { STOP: 'up', SIGNAL: signal, AT: 'again' });
      expect(result.ok).toBe(false);
      expect(result.output).toContain(restored);
      expect((await box.settings()).equals(box.original)).toBe(true);
      const calls = await box.read('calls');
      // The second signal came while the exit trap was cleaning up, before the restore.
      expect(calls).toMatch(/docker ps -aq [^\n]*\n(.*\n)*up sees nothing\nsmoke sees nothing\n$/);
      expect(ups(calls)).toHaveLength(2);
      await expectNoSecrets(box, await withLogs(box, result.output));
    },
  );

  it('stops before changing anything when an answer does not come', async () => {
    const box = await creemServer(dirs, 'test');
    // The terminal closes after the key: the secret is never answered.
    const result = await box.setup([box.key]);
    expect(result.ok).toBe(false);
    expect(result.output).toContain(
      'could not read secret from the terminal. Nothing was changed.',
    );
    await expectUnchanged(box);
    expect(await box.read('calls')).not.toMatch(/ run |checked/);
    await expectNoSecrets(box, result.output);
  });

  it('gives every prompt the same 10 minute limit', async () => {
    const script = await readFile(fromRoot('scripts/deploy/creem-setup.sh'), 'utf8');
    const reads = script.split('\n').filter((line) => /\bread\b.*<\/dev\/tty/.test(line));
    expect(reads.length).toBeGreaterThan(0);
    for (const line of reads) expect(line).toContain('"${flags[@]}"');
    expect(script).toContain('flags=(-r -t 600)');
    expect(script).toMatch(/^ask\(\) \{/m);
    expect(script.match(/<\/dev\/tty/g)).toHaveLength(reads.length);
  });

  it('leaves the settings intact when interrupted during the switch', async () => {
    const box = await creemServer(dirs, 'test');
    const result = await box.setup(undefined, { STOP: 'mv', AT: '.env.creem.', SIGNAL: 'TERM' });
    expect(result.ok).toBe(false);
    expect((await box.settings()).equals(box.original)).toBe(true);
    expect((await box.files()).filter((name) => /^\.env\.(creem|restore)\./.test(name))).toEqual(
      [],
    );
    expect(result.output).not.toContain('ERROR');
    await expectNoSecrets(box, result.output);
  });

  it('runs the check CLI from the path the api build gives its source', async () => {
    const box = await creemServer(dirs, 'test');
    expect((await box.setup()).ok).toBe(true);
    const paths = new Set(
      [...(await box.read('calls')).matchAll(/ api node (\S+)/g)].map((match) => match[1]!),
    );
    expect([...paths]).toEqual(['apps/api/dist/modules/billing/creem-check.cli.js']);
    const build = JSON.parse(await readFile(fromRoot('apps/api/tsconfig.build.json'), 'utf8'));
    expect(build.compilerOptions).toMatchObject({ rootDir: 'src', outDir: 'dist' });
    for (const path of paths) {
      const source = path.replace('apps/api/dist/', 'apps/api/src/').replace(/\.js$/, '.ts');
      expect(existsSync(fromRoot(source)), source).toBe(true);
    }
  });
});
