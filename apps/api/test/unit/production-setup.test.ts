import { existsSync } from 'node:fs';
import { chmod, cp, readdir, rename, rm, stat, symlink } from 'node:fs/promises';
import { getBrand } from '@wp/config/brand';
import { fromRoot } from '@wp/config/paths';
import { afterEach, describe, expect, it } from 'vitest';
import { runner, server } from './script-fixtures.js';

const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

const file = '.env.production';
const key = 'var/secrets/backup.key';
const unit = 'etc/systemd/system/wedding-prod-backup';
const exists = (box: Awaited<ReturnType<typeof server>>, name: string) =>
  existsSync(box.path(name));
const deployed = async () => {
  const box = await server(dirs);
  const setup = await box.run(box.answers);
  expect(setup.ok, setup.output).toBe(true);
  return { ...box, setup, settings: await box.read(file) };
};

describe('production setup', { timeout: 15_000 }, () => {
  it('creates independent secrets, checks both buckets and schedules backups without deploying', async () => {
    const box = await deployed();
    const settings = box.settings;
    for (const line of [
      'PAYMENTS_DRIVER=off',
      'IMAGE_PREFIX=ghcr.io/klukvas/wedding-planner-production',
      'FEATURE_AI_ASSISTANT=off',
      'FEATURE_ANNUAL_BILLING=off',
      'MAIL_DRIVER=resend',
      `MAIL_FROM="${getBrand({}).name} <from@site.example>"`,
      'STORAGE_DRIVER=s3',
      'WEB_ORIGIN=https://site.example',
      'BRAND_DOMAIN=site.example',
    ]) {
      expect(settings.split('\n').includes(line)).toBe(true);
    }
    expect(settings.includes('ALLOW_FAKE_PROVIDERS')).toBe(false);
    const generated = [
      ...settings.matchAll(
        /^(?:POSTGRES_PASSWORD|APP_SECRET|INTERNAL_API_SECRET|INVITE_TOKEN_SECRET)=([a-f0-9]{64})$/gm,
      ),
    ].map((match) => match[1]!);
    generated.push((await box.read(key)).trim());
    expect(new Set(generated).size).toBe(5);
    for (const name of [file, key]) expect((await stat(box.path(name))).mode & 0o777).toBe(0o600);
    expect(box.setup.output.match(/\[hidden\]/g)).toHaveLength(6);
    expect(box.setup.output).toContain('Check DNS');
    const before = await box.read('calls');
    expect(before).not.toMatch(/ up | build |systemctl start .*service|POST/);
    expect(before).toContain('https://api.resend.com/domains');
    for (const bucket of ['files-bucket', 'backup-bucket']) {
      expect(before).toContain('list-objects-v2 --bucket ' + bucket);
      const object = before.split('\n').filter((call) => call.includes('s3://' + bucket));
      expect(object).toHaveLength(3);
      expect(object[2]).toContain('s3 rm');
      expect(new Set(object.map((line) => line.match(/setup-check-\w+/)?.[0])).size).toBe(1);
    }
    expect(await box.read(unit + '.service')).toContain(
      'ConditionPathExists=' + box.root + '/var/releases/current\n',
    );
    expect(await box.read(unit + '.service')).toContain(
      'ExecStart=/usr/bin/env -i HOME=/root ENV_FILE=',
    );
    expect(await box.read(unit + '.timer')).toContain(
      'OnCalendar=*-*-* 02:17:00 UTC\nPersistent=true',
    );
    expect((await box.validate()).ok).toBe(true);
    expect(await box.read('calls')).toBe(before);
    const check = await box.check({
      REPLY: '{"name":"restricted_api_key"}\n401',
      DOCKER_HOST: 'inherited',
      BACKUP_S3_BUCKET: 'wrong',
      COMPOSE_EXTRA_FILE: 'docker-compose.test.yml',
    });
    expect(check.ok, check.output).toBe(true);
    expect(check.output).toContain('send-only');
    const calls = await box.read('calls');
    expect(calls.slice(before.length)).not.toMatch(/systemctl|install |mv |swapon/);
    const output = box.setup.output + check.output + calls + (await box.read('argv'));
    for (const marker of [...generated, ...box.markers])
      expect(output.includes(marker)).toBe(false);
  });

  it('rejects monitoring URLs that would hide /fail in a query or fragment', async () => {
    const box = await deployed();
    const monitor = box.answers.at(-1)!;
    for (const suffix of ['?token=private', '#fragment', '?', '#']) {
      await box.write(file, box.settings.replace(monitor, monitor + suffix));
      for (const result of [await box.validate(), await box.check()]) {
        expect(result.ok).toBe(false);
        expect(result.output).toContain('BACKUP_PING_URL');
        expect(result.output).toContain('/fail');
        expect(result.output).not.toContain(monitor);
      }
    }
    const missing = box.settings.replace(monitor, '');
    await box.write(file, missing);
    const result = await box.run([monitor + '#fragment']);
    expect(result.ok).toBe(false);
    expect(result.output).toContain('/fail');
    expect(result.output).not.toContain(monitor);
    expect(await box.read(file)).toBe(missing);
  });

  it('never pings the success address when backup validation rejects the URL', async () => {
    const box = await runner(dirs);
    const script = 'scripts/backup/backup.sh';
    await cp(fromRoot(script), box.path(script));
    for (const suffix of ['?token=private', '#fragment']) {
      await box.write(file, 'BACKUP_PING_URL=https://monitor.example/job' + suffix + '\n');
      const result = await box.exec(script);
      expect(result.ok).toBe(false);
      expect(result.output).toContain('skipped invalid BACKUP_PING_URL');
      expect(await box.read('calls')).not.toContain('curl');
    }
  });

  it('keeps the Sentry project ID at the end of the path used for envelopes', async () => {
    const box = await deployed();
    const dsn = 'https://key@errors.example:8443/prefix/42';
    for (const suffix of ['', '?source=server', '/', 'extra', '?next=/99']) {
      await box.write(file, box.settings + 'SENTRY_DSN=' + dsn + suffix + '\n');
      const result = await box.validate();
      expect(result.ok, suffix).toBe(suffix === '' || suffix === '?source=server');
      expect(result.output).not.toContain(dsn);
    }
  });

  it('accepts only an empty or production counter key and never prints it', async () => {
    const box = await deployed();
    const key = 'mlk_prod_pk_0123456789abcdefghjkmnpqrstvwxyz0';
    for (const [value, ok] of [
      ['', true],
      [key, true],
      [key.replace('prod', 'stg'), false],
      [key.slice(0, -1), false],
      [key + '0', false],
      [key.toUpperCase(), false],
      [key.replace(/.$/, 'u'), false],
      ['mlk_prod_sk_0123456789abcdefghjkmnpqrstvwxyz0', false],
    ] as const) {
      await box.write(file, box.settings + 'METRILARK_PROJECT_KEY=' + value + '\n');
      const result = await box.validate();
      expect(result.ok, value).toBe(ok);
      if (!ok) expect(result.output).toContain('METRILARK_PROJECT_KEY');
      if (value) expect(result.output).not.toContain(value);
    }
  });

  it('allows only a bare address or one quoted brand and address for MAIL_FROM', async () => {
    const box = await deployed();
    const address = 'from@site.example';
    for (const sender of [address, `"Our Brand <${address}>"`]) {
      const content = box.settings.replace(/^MAIL_FROM=.*$/m, 'MAIL_FROM=' + sender);
      await box.write(file, content);
      expect((await box.validate()).ok).toBe(true);
      expect((await box.run()).ok).toBe(true);
      expect(await box.read(file)).toBe(content);
    }
    for (const sender of [
      `"${address}"`,
      `Brand <${address}>`,
      `'Brand <${address}>'`,
      `" <${address}>"`,
      `"Brand<${address}>"`,
      `"$NAME <${address}>"`,
      `"A\\B <${address}>"`,
      `"A" <${address}>"`,
      `"A <${address}> <${address}>"`,
      '"Brand <invalid>"',
    ]) {
      await box.write(file, box.settings.replace(/^MAIL_FROM=.*$/m, 'MAIL_FROM=' + sender));
      expect((await box.validate()).ok, sender).toBe(false);
    }
  });

  it('keeps complete files, repairs swap and timer, then asks only for a missing key', async () => {
    const box = await deployed();
    const saved = await box.read(key);
    const inode = (await stat(box.path(file))).ino;
    await box.write('proc/meminfo', 'MemTotal: 4000000 kB\n');
    await rm(box.path(unit + '.timer'));
    expect((await box.run()).ok).toBe(true);
    expect((await stat(box.path(file))).ino).toBe(inode);
    expect(await box.read(file)).toBe(box.settings);
    expect(exists(box, unit + '.timer')).toBe(true);
    expect(await box.read('proc/swaps')).toContain('/swapfile');
    await box.write('etc/fstab', '');
    await box.write('proc/swaps', '');
    await box.write(file, box.settings.replace(/^RESEND_API_KEY=.*$/m, 'RESEND_API_KEY='));
    const repaired = await box.run([box.answers[3]!]);
    expect(repaired.ok, repaired.output).toBe(true);
    expect(repaired.output.match(/\[hidden\]/g)).toHaveLength(1);
    expect(await box.read('proc/swaps')).toContain('/swapfile');
    expect(await box.read('etc/fstab')).toContain('/swapfile none swap sw 0 0');
    expect((await box.read(file)).trim().split('\n').sort()).toEqual(
      box.settings.trim().split('\n').sort(),
    );
    expect(await box.read(key)).toBe(saved);
  });

  it('requires saved settings before generating secrets for an existing database', async () => {
    const box = await server(dirs);
    const result = await box.run([], { VOLUMES: 'other\nwedding-prod_postgres-data' });
    expect(result.ok).toBe(false);
    expect(result.output).toContain('Restore the saved settings');
    expect((await box.run(box.answers, { VOLUMES: 'error' })).ok).toBe(false);
    expect(exists(box, file)).toBe(false);
    expect(exists(box, key)).toBe(false);
    expect((await box.run(box.answers, { VOLUMES: 'wedding-test_postgres-data' })).ok).toBe(true);
    expect((await box.run([], { VOLUMES: 'wedding-prod_postgres-data' })).ok).toBe(true);
  });

  it('reclaims the same swap staging file after repeated kills before publication', async () => {
    const box = await deployed();
    await box.write('proc/meminfo', 'MemTotal: 4000000 kB\n');
    const swapFiles = async () => (await readdir(box.root)).filter((f) => f.startsWith('swapfile'));
    for (let attempt = 0; attempt < 2; attempt++) {
      const result = await box.run([], { STOP: 'mv', AT: '/swapfile', SIGNAL: 'KILL' });
      expect(result.ok).toBe(false);
      expect(await swapFiles()).toEqual(['swapfile.wedding-prod.tmp']);
    }
    expect((await box.run()).ok).toBe(true);
    expect(await swapFiles()).toEqual(['swapfile']);
    expect(await box.read('proc/swaps')).toContain('/swapfile');
  });

  it('requires explicit consent and warns about backups for local files', async () => {
    const box = await server(dirs);
    const input = [...box.answers.slice(0, 4), 'fs', 'true', ...box.answers.slice(10)];
    const result = await box.run(input);
    expect(result.ok, result.output).toBe(true);
    expect(result.output).toContain('separate backup');
    expect((await box.read(file)).includes('ALLOW_LOCAL_STORAGE=true')).toBe(true);
    expect(await box.read('calls')).not.toContain('files-bucket');
    await box.write(file, (await box.read(file)).replace('ALLOW_LOCAL_STORAGE=true', ''));
    expect((await box.validate()).ok).toBe(false);
    expect((await box.run(['no'])).ok).toBe(false);
  });

  it.each(['INT', 'TERM', 'KILL'])(
    'recovers after %s at each publishing boundary',
    async (signal) => {
      for (const [stop, at] of [
        ['mv', 'backup.key'],
        ['mv', file],
        ['install', '.timer'],
      ] as const) {
        const box = await server(dirs);
        const result = await box.run(box.answers, { SIGNAL: signal, STOP: stop, AT: at });
        expect(result.ok).toBe(false);
        expect(exists(box, file)).toBe(stop === 'install');
        const saved = exists(box, key) ? await box.read(key) : null;
        expect(Boolean(saved)).toBe(at !== 'backup.key');
        if (exists(box, file)) expect((await box.validate()).ok).toBe(true);
        const rerun = await box.run(exists(box, file) ? [] : box.answers);
        expect(rerun.ok, rerun.output).toBe(true);
        if (saved) expect(await box.read(key)).toBe(saved);
        expect(exists(box, unit + '.timer')).toBe(true);
      }
    },
  );

  it('refuses production settings before the stand can replace the image prefix', async () => {
    const box = await deployed();
    const result = await box.run(
      [],
      { IMAGE_PREFIX: 'ghcr.io/test/stand', COMPOSE_EXTRA_FILE: 'docker-compose.test.yml' },
      ['test-stand.sh', 'stand.example'],
    );
    expect(result.ok).toBe(false);
    expect(await box.read(file)).toBe(box.settings);
  });

  it('serializes competing installers', async () => {
    const box = await server(dirs);
    const results = await Promise.all([box.run(box.answers), box.run(box.answers)]);
    expect(results.filter((result) => result.ok)).toHaveLength(1);
    expect(results.find((result) => !result.ok)?.output).toContain('another setup');
    expect((await box.validate()).ok).toBe(true);
  });

  it('never replaces a lost key for existing local or remote encrypted backups', async () => {
    const box = await deployed();
    await rm(box.path(key));
    expect((await box.check()).ok).toBe(false);
    expect((await box.run([], { OLD: '1' })).ok).toBe(false);
    await box.write('var/backups/db-old.dump.enc', 'copy');
    expect((await box.run()).ok).toBe(false);
    expect(exists(box, key)).toBe(false);
  });

  it.each([
    [{ REPLY: '{"name":"restricted_api_key"}\n403' }, 'inactive'],
    [{ REPLY: '{"name":"validation_error"}\n400' }, 'refused'],
    [{ REPLY: '{"name":"validation_error"}\n401' }, 'refused'],
    [{ REPLY: '{"name":"suspended_api_key"}\n403' }, 'refused'],
    [{ REPLY: '{}\n429' }, 'rate limit'],
    [{ TIMEOUT: '1' }, 'network'],
    [{ DENIED: 'files' }, 'S3_BUCKET'],
    [{ DENIED: 'backup' }, 'BACKUP_S3_BUCKET'],
    [{ S3_FAIL: 'list-objects-v2' }, 'list'],
    [{ S3_FAIL: 's3 cp' }, 'write'],
    [{ CORRUPT: '1' }, 'comparison'],
    [{ S3_FAIL: 's3 rm' }, 'delete'],
    [{ BUSY: '1' }, 'port 80'],
  ] as const)('does not publish when a check fails (%j)', async (env, message) => {
    const box = await server(dirs);
    const result = await box.run(box.answers, env);
    expect(result.ok).toBe(false);
    expect(result.output).toContain(message);
    expect(exists(box, file)).toBe(false);
    expect(exists(box, key)).toBe(false);
    for (const marker of box.markers) expect(result.output.includes(marker)).toBe(false);
    if (message === 'comparison') expect(exists(box, 'object')).toBe(false);
  });

  it('rejects unsafe settings without execution, repair or disclosure', async () => {
    const box = await deployed();
    for (const bad of [
      'COMPOSE_EXTRA_FILE=docker-compose.test.yml',
      'ALLOW_FAKE_PROVIDERS=false',
      'DEPLOY_TARGET=test',
      'APP_SECRET=duplicate',
      'SENTRY_DSN=$(touch dangerous)',
      'SENTRY_DSN="quoted"',
      'SENTRY_DSN=bad value',
      'SENTRY_DSN=bad\\value',
      'SENTRY_DSN=bad\0value',
      'broken',
    ]) {
      const content = box.settings + bad + '\n';
      await box.write(file, content);
      const result = await box.run();
      expect(result.ok).toBe(false);
      expect(result.output).not.toContain(bad);
      expect(await box.read(file)).toBe(content);
    }
    expect(exists(box, 'dangerous')).toBe(false);
    for (const [from, to] of [
      ['backup-bucket', 'files-bucket'],
      [box.answers[13]!, box.answers[8]!],
      [box.answers[14]!, box.answers[9]!],
      ['https://site.example', 'http://site.example'],
      ['help@site.example', 'invalid'],
      ['MAIL_DRIVER=resend', 'MAIL_DRIVER=file'],
      ['ghcr.io/klukvas/wedding-planner-production', 'ghcr.io/klukvas/wedding-planner'],
    ] as const) {
      await box.write(file, box.settings.replace(from, to));
      expect((await box.validate()).ok).toBe(false);
    }
    await box.write(file, box.settings);
    for (const name of [file, key]) {
      await chmod(box.path(name), 0o644);
      expect((await box.run()).ok).toBe(false);
      await chmod(box.path(name), 0o600);
      await rename(box.path(name), box.path(name + '.saved'));
      await symlink(box.path(name + '.saved'), box.path(name));
      expect((await box.run()).ok).toBe(false);
      await rm(box.path(name));
      await rename(box.path(name + '.saved'), box.path(name));
    }
  });
});

it('preserves the stand settings, output and both units byte for byte', async () => {
  const box = await server(dirs);
  await box.write(
    'bin/openssl',
    '#!/bin/bash\nif [ "$3" = 6 ]; then echo testpassword; else echo standsecret; fi\n',
    0o755,
  );
  const args = ['test-stand.sh', 'stand.example', 'r2'];
  const first = await box.run([], {}, args);
  expect(first.output).toBe(`deploy r2
Backups run every night: tomorrow

The test stand is ready.
  Site:     https://stand.example
  Mailbox:  https://stand.example/mail/
  Mailbox login:    test
  Mailbox password: testpassword
`);
  const settings = `COMPOSE_EXTRA_FILE=docker-compose.test.yml
COMPOSE_PROJECT_NAME=wedding-test
SITE_ADDRESS=stand.example
WEB_ORIGIN=https://stand.example
BRAND_DOMAIN=stand.example
POSTGRES_PASSWORD=standsecret
APP_SECRET=standsecret
INVITE_TOKEN_SECRET=standsecret
INTERNAL_API_SECRET=standsecret
ALLOW_FAKE_PROVIDERS=true
FAKE_PAYMENTS_SECRET=standsecret
MAIL_DRIVER=smtp
SMTP_URL=smtp://mailpit:1025
MAIL_FROM="Wedding Planner <no-reply@stand.example>"
SUPPORT_EMAIL=support@stand.example
GATE_USER=test
GATE_PASSWORD=testpassword
GATE_BASIC=${Buffer.from('test:testpassword').toString('base64')}
`;
  expect(await box.read(file)).toBe(settings);
  const base = 'etc/systemd/system/wedding-test-backup';
  expect(await box.read(base + '.service')).toBe(`[Unit]
Description=Backup of wedding-test
After=docker.service
Requires=docker.service

[Service]
Type=oneshot
WorkingDirectory=${box.root}
Environment=HOME=/root ENV_FILE=${box.path(file)}
ExecStart=${box.root}/scripts/backup/backup.sh
`);
  expect(await box.read(base + '.timer')).toBe(`[Unit]
Description=Nightly backup of wedding-test

[Timer]
OnCalendar=*-*-* 02:17:00 UTC
Persistent=true

[Install]
WantedBy=timers.target
`);
  const again = await box.run([], { CI: '1' }, args);
  expect(again.output).toBe(`deploy r2
Backups run every night: tomorrow
The test stand is ready: https://stand.example (the mailbox password is in ${box.path(file)})
`);
  expect((await box.read('calls')).match(/systemctl start /g)).toHaveLength(1);
  expect((await box.validate()).ok).toBe(false);
  expect((await box.run()).ok).toBe(false);
  expect(await box.read(file)).toBe(settings);
});
