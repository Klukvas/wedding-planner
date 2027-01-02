/** The server status command against stand-ins for Docker, systemd and df that record what they were asked. */
import { chmod, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fromRoot } from '@wp/config/paths';
import { describe, expect, it } from 'vitest';
import {
  HOUR,
  OTHER_TAG,
  READS,
  REDIS_READS,
  STRIKING,
  TAG,
  UUID,
  bashIsModern,
  expectAllWell,
  hostWarns,
  idOf,
  imageIdOf,
  iso,
  line,
  pino,
  problems,
  sandbox,
  snapshot,
  stampOf,
  systemdTime,
  world,
  type World,
} from './status-box.js';

// macOS ships bash 3.2, which the server never runs.
describe.skipIf(process.platform === 'darwin' && !(await bashIsModern()))(
  'status.sh',
  { timeout: 60_000 },
  () => {
    it('says all is well, in sections of marked lines, and reads only', async () => {
      const box = await sandbox(world());
      const repository = fromRoot('scripts');
      const before = await snapshot(box.state, box.backups, box.work, box.envFile, repository);
      const result = await box.run();
      await expectAllWell(result);
      expect(result.stderr).toBe('');
      const lines = result.stdout.trimEnd().split('\n');
      for (const text of lines) expect(text).toMatch(/^(ok {3}|WARN |FAIL |\? {4}|- {4}|-- )/);
      expect(lines.filter((text) => text.startsWith('-- ')).map((text) => text.slice(3))).toEqual([
        'release',
        'containers',
        'memory and disk',
        'queues',
        'last backup',
        'errors of 24 hours',
        'slow queries of 24 hours',
        expect.stringMatching(/^All is well\.$|^Something needs a look/),
      ]);
      expect(result.stdout).toContain(`ok   current release ${TAG}`);
      expect(result.stdout).toContain(`ok   api, worker and web run release ${TAG}`);
      expect(result.stdout).toMatch(/^ok +api runs and is healthy since /m);
      expect(result.stdout).toMatch(/^ok +migrate finished with 0 at /m);
      expect(result.stdout).toMatch(/^ok +cron: next run \d{4}-\d\d-\d\d \d\d:\d\d UTC$/m);
      expect(result.stdout).toMatch(/^ok +the last complete backup is from .*, 2 hours ago$/m);
      expect(result.stdout).toMatch(/^ok +redis holds 1 MiB of its 32 MiB ceiling$/m);
      expect(result.stdout).toMatch(/^ok +api: 0 error lines$/m);
      expect(result.stdout).toMatch(/^- +next nightly run /m);

      for (const call of await box.calls('docker')) expect(call).toMatch(READS);
      for (const call of await box.calls('redis')) expect(call).toMatch(REDIS_READS);
      expect((await box.calls('docker')).join('\n')).not.toMatch(/\.Env\b/);
      expect(await snapshot(box.state, box.backups, box.work, box.envFile, repository)).toEqual(
        before,
      );
    });

    it('reads both forms of current', async () => {
      const w = world();
      w.pointer = 'link';
      const result = await sandbox(w).then((box) => box.run());
      await expectAllWell(result);
      expect(result.stdout).toContain(`ok   current release ${TAG}`);
    });

    it('knows the stand from production', async () => {
      const result = await sandbox(world('production')).then((box) => box.run());
      await expectAllWell(result);
      expect(result.stdout).toMatch(/^- +this server runs production$/m);
      expect(result.stdout).not.toContain('mailpit');

      const stand = world();
      stand.tag = 'r2';
      stand.containers = stand.containers.map((c) => ({ ...c, image: c.image.replace(TAG, 'r2') }));
      for (const c of stand.containers) stand.images[c.image] = imageIdOf(c.image);
      const onStand = await sandbox(stand).then((box) => box.run());
      await expectAllWell(onStand);
      expect(onStand.stdout).toMatch(/^- +this server runs the test stand$/m);
      expect(onStand.stdout).toContain('ok   current release r2');

      const wrong = world('production');
      wrong.tag = 'r2';
      const refused = await sandbox(wrong).then((box) => box.run());
      expect(refused.code).toBe(1);
      expect(refused.stdout).toMatch(/^FAIL current is not a valid release record/m);
    });

    const signals: [string, (w: World) => void, RegExp, number][] = [
      [
        'a service on another release',
        (w) => {
          const api = w.containers.find((c) => c.service === 'api')!;
          api.image = `wedding-planner-api:${OTHER_TAG}`;
          w.images[api.image] = imageIdOf(api.image);
        },
        new RegExp(`^FAIL api runs release ${OTHER_TAG}, current is ${TAG}$`, 'm'),
        1,
      ],
      [
        'an image replaced under the same tag',
        (w) => {
          w.images[`wedding-planner-worker:${TAG}`] = imageIdOf('something else');
        },
        /^FAIL worker: its image was replaced under the same tag/m,
        1,
      ],
      [
        'a missing service',
        (w) => {
          w.containers = w.containers.filter((c) => c.service !== 'caddy');
        },
        /^FAIL caddy: no container$/m,
        1,
      ],
      [
        'an unhealthy service',
        (w) => {
          w.containers.find((c) => c.service === 'web')!.health = 'unhealthy';
        },
        /^FAIL web runs but is unhealthy since /m,
        1,
      ],
      [
        'a stopped service',
        (w) => {
          Object.assign(
            w.containers.find((c) => c.service === 'worker')!,
            { status: 'exited', exit: 137 },
          );
        },
        /^FAIL worker is exited \(exit 137\)$/m,
        1,
      ],
      [
        'a failed migration',
        (w) => {
          w.containers.find((c) => c.service === 'migrate')!.exit = 3;
        },
        /^FAIL migrate ended with 3/m,
        1,
      ],
      [
        'old restarts, as information',
        (w) => {
          w.containers.find((c) => c.service === 'worker')!.restarts = 4;
        },
        /^- +worker was started again by Docker 4 times$/m,
        0,
      ],
      [
        'a restart within the hour',
        (w) => {
          Object.assign(
            w.containers.find((c) => c.service === 'api')!,
            {
              restarts: 2,
              started: iso(10 * 60_000),
            },
          );
        },
        /^WARN api was started again by Docker 2 times, last within the hour$/m,
        1,
      ],
      [
        'a container killed for memory in 24 hours',
        (w) => {
          w.events = ['worker', 'worker'];
        },
        /^WARN worker was killed for lack of memory 2 times in 24 hours$/m,
        1,
      ],
      [
        'a container near its memory limit',
        (w) => {
          w.stats.api = 95;
        },
        /^WARN near their memory limit: api 95%$/m,
        1,
      ],
      [
        'redis near its ceiling',
        (w) => {
          w.redis['INFO memory'] = 'used_memory:30408704\\r\\nmaxmemory:33554432\\r\\n';
        },
        /^WARN redis holds 29 MiB of its 32 MiB ceiling/m,
        1,
      ],
      [
        'a full backup disk',
        (w) => {
          w.dfFor.backups = 96;
        },
        /^FAIL disk of the backups: only [\d.]+ GiB free, 96% used$/m,
        1,
      ],
      [
        'an overdue delayed job',
        (w) => {
          w.redis['ZCARD wp:pdf:delayed'] = '1';
          w.redis['ZRANGE wp:pdf:delayed 0 0 WITHSCORES'] =
            `zz-secret-job\\n${(Date.now() - 20 * 60_000) * 4096 + 7}`;
        },
        /^FAIL pdf: 0 waiting, 0 active, 1 delayed, 0 failed; a delayed job is due since .*: is the worker running\?$/m,
        1,
      ],
      [
        'a cron that stopped',
        (w) => {
          w.redis['ZSCORE wp:cron:repeat tick'] = String(Date.now() - HOUR);
        },
        /^FAIL cron: its run was due at .* and did not happen$/m,
        1,
      ],
      [
        'a cron without a schedule',
        (w) => {
          delete w.redis['ZSCORE wp:cron:repeat tick'];
        },
        /^FAIL cron has no schedule/m,
        1,
      ],
      [
        'jobs that wait with nobody working',
        (w) => {
          w.redis['LLEN wp:mail:wait'] = '3';
        },
        /^WARN mail: 3 waiting, 0 active, 0 delayed, 0 failed; none is being worked on$/m,
        1,
      ],
      [
        'a job that waits for hours',
        (w) => {
          w.redis['LLEN wp:ai:wait'] = '1';
          w.redis['LLEN wp:ai:active'] = '1';
          w.redis['LINDEX wp:ai:wait -1'] = 'zz-secret-job-9';
          w.redis['HGET wp:ai:zz-secret-job-9 timestamp'] = String(Date.now() - 2 * HOUR);
        },
        /^WARN ai: the job that waits longest was created 2 hours ago$/m,
        1,
      ],
      [
        'a paused queue',
        (w) => {
          w.redis['HGET wp:pdf:meta paused'] = '1';
        },
        /^WARN pdf: .*; the queue is paused$/m,
        1,
      ],
      [
        'waiting mail held back by the rate limit',
        (w) => {
          w.redis['LLEN wp:mail:wait'] = '2';
          w.redis['PTTL wp:mail:limiter'] = '800';
          w.redis['ZCARD wp:mail:delayed'] = '4';
          w.redis['ZRANGE wp:mail:delayed 0 0 WITHSCORES'] = `7\\n${(Date.now() + HOUR) * 4096}`;
        },
        /^ok +mail: 2 waiting, 0 active, 4 delayed, 0 failed$/m,
        0,
      ],
      [
        'failed jobs, as information',
        (w) => {
          w.redis['ZCARD wp:mail:failed'] = '2';
          w.redis['ZREVRANGE wp:mail:failed 0 0 WITHSCORES'] =
            `zz-secret-job-3\\n${Date.now() - HOUR}`;
        },
        /^- +mail: the newest failure \d{4}-\d\d-\d\d \d\d:\d\d UTC$/m,
        0,
      ],
      [
        'an old backup',
        (w) => {
          const stamp = stampOf(30 * HOUR);
          w.backups = [`db-${stamp}.dump`, `journal-${stamp}.jsonl`, `files-${stamp}.list`];
        },
        /^FAIL the last complete backup is from .*, 30 hours ago$/m,
        1,
      ],
      [
        'an incomplete newest backup',
        (w) => {
          const stamp = stampOf(HOUR);
          w.backups.push(`db-${stamp}.dump.enc`, `journal-${stamp}.jsonl`);
        },
        /^FAIL the newest dump has no journal or no finished file list/m,
        1,
      ],
      [
        'a newest backup whose file list is unfinished',
        (w) => {
          const stamp = stampOf(HOUR);
          w.backups.push(
            `db-${stamp}.dump.enc`,
            `journal-${stamp}.jsonl`,
            `files-${stamp}.list.enc`,
            `files-${stamp}.unfinished.enc`,
          );
        },
        /^FAIL the newest dump has no journal or no finished file list/m,
        1,
      ],
      [
        'no backup at all',
        (w) => {
          w.backups = [];
        },
        /^FAIL no complete backup/m,
        1,
      ],
      [
        'a failed last run, though older files exist',
        (w) => {
          Object.assign(w.service, { Result: 'exit-code', ExecMainStatus: '1' });
        },
        /^FAIL the last nightly run failed \(exit-code, exit 1\) at /m,
        1,
      ],
      [
        'a failed last run with an exit status that is no number',
        (w) => {
          Object.assign(w.service, { Result: 'exit-code', ExecMainStatus: 'zz-secret-7' });
        },
        /^FAIL the last nightly run failed \(exit-code\) at \d{4}-\d\d-\d\d \d\d:\d\d UTC$/m,
        1,
      ],
      [
        'a nightly run that never ran',
        (w) => {
          Object.assign(w.service, { ExecMainExitTimestamp: '', InvocationID: '' });
        },
        /^- +the nightly backup has not run yet$/m,
        0,
      ],
      [
        'no next nightly run, as n/a',
        (w) => {
          w.timer = 'NextElapseUSecRealtime=n/a';
        },
        /^WARN no next nightly backup is scheduled$/m,
        1,
      ],
      [
        'no next nightly run, as nothing',
        (w) => {
          w.timer = 'NextElapseUSecRealtime=';
        },
        /^WARN no next nightly backup is scheduled$/m,
        1,
      ],
      [
        'warnings in the last run',
        (w) => {
          w.journal.push('warning: zz-secret-warning guest@example.com', 'warning: the bucket');
        },
        /^WARN the last run wrote 2 warning lines$/m,
        1,
      ],
      [
        'no nightly backup installed',
        (w) => {
          w.service.LoadState = 'not-found';
        },
        /^FAIL no nightly backup is installed/m,
        1,
      ],
      [
        'a failed release that could not be undone',
        () => {},
        /^FAIL a failed release could not be undone/m,
        1,
      ],
      [
        'errors of database, Redis and Caddy, as information',
        (w) => {
          w.logs.postgres!.err!.push(
            line(
              1000,
              '2027-01-01 10:00:00.000 UTC [7] ERROR:  duplicate key zz-secret guest@example.com',
            ),
            line(1000, '2027-01-01 10:00:00.000 UTC [7] FATAL:  password authentication failed'),
          );
          w.logs.redis!.out!.push(line(1000, '1:M 01 Jan 2027 10:00:00.000 # WARNING zz-secret'));
          w.logs.caddy!.err!.push(
            line(
              1000,
              '{"level":"error","msg":"zz-secret","request":{"uri":"/?email=guest@example.com"}}',
            ),
          );
        },
        /^- +postgres 2 error lines, redis 1 warning line, caddy 1 error line$/m,
        0,
      ],
    ];

    it.each(signals)('reports %s', async (_name, change, expected, code) => {
      const w = world();
      change(w);
      const box = await sandbox(w);
      if (_name.startsWith('a failed release'))
        await writeFile(join(box.state, 'recovery-failed'), `${TAG}\n`);
      const result = await box.run();
      expect(result.stdout).toMatch(expected);
      if (code === 0) await expectAllWell(result);
      else expect(result.code).toBe(1);
      for (const value of STRIKING) expect(result.stdout + result.stderr).not.toContain(value);
    });

    it('reads the times of systemd in the form it writes them', async () => {
      const w = world();
      const ended = Date.UTC(2027, 0, 1, 3, 30, 12);
      w.service.ExecMainExitTimestamp = 'Fri 2027-01-01 03:30:12 UTC';
      w.timer = `NextElapseUSecRealtime=${systemdTime(ended + 24 * HOUR)}`;
      const box = await sandbox(w);
      const result = await box.run();
      expect(result.stdout).toMatch(
        /^ok +the last nightly run ended well at 2027-01-01 03:30 UTC$/m,
      );
      expect(result.stdout).toMatch(/^- +next nightly run 2027-01-02 03:30 UTC$/m);
      for (const call of await box.calls('systemctl')) expect(call).not.toContain('--timestamp');
    });

    const oddTimes: [string, (w: World) => void, RegExp, RegExp][] = [
      [
        'a last run time in the unix form',
        (w) => {
          w.service.ExecMainExitTimestamp = '@1767238212';
        },
        /^\? +the last nightly run: systemctl gave a time in an unexpected form$/m,
        /^ok +the last nightly run/m,
      ],
      [
        'a last run time in another zone',
        (w) => {
          w.service.ExecMainExitTimestamp = 'Fri 2027-01-01 03:30:12 CET';
        },
        /^\? +the last nightly run: systemctl gave a time in an unexpected form$/m,
        /^ok +the last nightly run/m,
      ],
      [
        'a next run in the unix form',
        (w) => {
          w.timer = 'NextElapseUSecRealtime=@1767238212';
        },
        /^\? +the next nightly run: systemctl gave an unexpected answer$/m,
        /^- +next nightly run/m,
      ],
      [
        'no answer for the next run',
        (w) => {
          w.timer = '';
        },
        /^\? +the next nightly run: systemctl gave an unexpected answer$/m,
        /^- +next nightly run/m,
      ],
    ];

    it.each(oddTimes)('says ? for %s, never ok', async (_name, change, expected, never) => {
      const w = world();
      change(w);
      const result = await sandbox(w).then((box) => box.run());
      expect(result.stdout).toMatch(expected);
      expect(result.stdout).not.toMatch(never);
      expect(problems(result.stdout).filter((text) => !text.startsWith('? '))).toEqual([]);
      expect(result.code).toBe((await hostWarns()) ? 1 : 2);
    });

    it.each([
      ['no tag', 'wedding-planner-api', /^\? +api: the release of its image cannot be read$/m],
      [
        'a name that is none',
        'zz-secret api',
        /^\? +api: the image of its container cannot be read$/m,
      ],
    ])(
      'does not say that all run the release when the image of api has %s',
      async (_name, image, expected) => {
        const w = world();
        w.containers.find((c) => c.service === 'api')!.image = image;
        w.images[image] = imageIdOf(image);
        const result = await sandbox(w).then((box) => box.run());
        expect(result.stdout).toMatch(expected);
        expect(result.stdout).not.toMatch(/run release/);
        expect(result.code).not.toBe(0);
        for (const value of STRIKING) expect(result.stdout + result.stderr).not.toContain(value);
      },
    );

    it('counts only the plain lines that begin an error, not warnings or stack lines', async () => {
      const at = (texts: string[]) => texts.map((text, i) => line(10 * 60_000 - i * 1000, text));
      const w = world();
      w.logs.web!.err = at([
        '\u001b[33m\u001b[1m\u26a0\u001b[22m\u001b[39m zz-secret warning of Next.js',
        '\u26a0 Invalid next.config.js options detected',
        '[web] Error report not sent (cap): zz-secret',
        '[web] Error report cap: state file store unavailable, keeping the cap in memory only',
        '(node:1) Warning: zz-secret guest@example.com',
      ]);
      w.logs.api!.err = at([
        'prisma:warn zz-secret',
        '(node:1) [DEP0040] DeprecationWarning: The `punycode` module is deprecated.',
      ]);
      const quiet = await sandbox(w).then((box) => box.run());
      await expectAllWell(quiet);
      for (const service of ['api', 'worker', 'web'])
        expect(quiet.stdout).toMatch(new RegExp(`^ok +${service}: 0 error lines$`, 'm'));

      w.logs.web!.err!.push(
        ...at([
          // Next.js marks its errors with a cross, and its error has a stack and fields.
          '\u001b[31m\u001b[1m\u2a2f\u001b[22m\u001b[39m Error: zz-secret render failed',
          '    at zz-secret (file.js:1:1)',
          '    at async render (file.js:2:2) {',
          "  digest: '12345'",
          '}',
          'TypeError [ERR_INVALID_URL]: Invalid URL',
          '  input: zz-secret guest@example.com',
          '[web] Error report cap: state directory not usable (zz-secret), using the fallback',
        ]),
      );
      // A crash of Node: its source line, the error, its stack and the version line.
      w.logs.api!.err!.push(
        ...at([
          '/app/apps/api/dist/main.js:10',
          "    throw new Error('zz-secret');",
          '    ^',
          '',
          'Error: zz-secret guest@example.com',
          '    at Object.<anonymous> (/app/apps/api/dist/main.js:10:11)',
          '',
          'Node.js v22.12.0',
        ]),
      );
      w.logs.worker!.err = at([
        'FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory',
        '----- Native stack trace -----',
        ' 1: 0xb8 node::OOMErrorHandler(char const*, v8::OOMDetails const&) [node]',
      ]);
      const result = await sandbox(w).then((box) => box.run());
      expect(result.code).toBe(1);
      expect(result.stdout).toMatch(/^WARN web: 3 error lines$/m);
      expect(result.stdout).toMatch(/^WARN api: 2 error lines$/m);
      expect(result.stdout).toMatch(/^WARN worker: 1 error line$/m);
      for (const value of STRIKING) expect(result.stdout + result.stderr).not.toContain(value);
    });

    it('skips one-off and script containers, and says when a script runs', async () => {
      const w = world();
      const api = w.containers.find((c) => c.service === 'api')!;
      w.containers.push(
        { ...api, oneoff: true, status: 'exited', health: '', id: idOf('oneoff') },
        { ...api, service: 'worker', script: true, health: '', id: idOf('script') },
      );
      const result = await sandbox(w).then((box) => box.run());
      await expectAllWell(result);
      expect(result.stdout).toMatch(
        /^- +1 script container of a backup, restore or release step running now$/m,
      );
      expect(result.stdout).not.toMatch(/containers where one is expected/);
    });

    it('says that a backup runs now instead of calling its set broken', async () => {
      const w = world();
      const stamp = stampOf(60_000);
      w.backups.push(
        `db-${stamp}.dump.enc.partial`,
        `db-${stamp}.dump.enc`,
        `journal-${stamp}.jsonl`,
      );
      w.backingUp = true;
      w.service.ActiveState = 'activating';
      const result = await sandbox(w).then((box) => box.run());
      await expectAllWell(result);
      expect(result.stdout).toMatch(/^- +a backup or restore runs now$/m);
      expect(result.stdout).toMatch(/^- +a newer backup is being written now$/m);
      expect(result.stdout).toMatch(/^- +the nightly backup runs now$/m);
      expect(result.stdout).toMatch(/while a backup or restore runs\.$/m);
    });

    it('says that a release runs now', async () => {
      const w = world();
      w.deploying = true;
      w.containers.find((c) => c.service === 'web')!.health = 'starting';
      const result = await sandbox(w).then((box) => box.run());
      expect(result.code).toBe(1);
      expect(result.stdout).toMatch(
        /^- +a release or rollback runs now: containers and queues below may show it half done$/m,
      );
      expect(result.stdout).toMatch(/^WARN web runs, health check still starting/m);
      expect(result.stdout).toMatch(/while a release or rollback runs\.$/m);
    });

    it('lists the last ten errors as time, service, code and request number only', async () => {
      const w = world();
      const secret = {
        message: 'zz-secret guest@example.com +380501234567 Shevchenko street 5',
        stack: 'Error: zz-secret\n    at BEGIN PRIVATE KEY sk_live_zz-secret',
      };
      const errors = [
        ...Array.from({ length: 9 }, (_, i) =>
          pino(20 * 60_000 - i * 1000, {
            level: 50,
            reqId: UUID,
            err: { type: 'Error', code: 'P2002', ...secret },
            msg: 'Unhandled error',
          }),
        ),
        // Escaped quotes in a message must not fake a field.
        pino(9 * 60_000, {
          level: 50,
          reqId: 'zz-secret-request',
          err: { type: 'TypeError', code: 'zz-secret-code', ...secret },
          msg: 'x","code":"Injected","reqId":"3f0c2a9e-5b1d-4c7e-9a8f-000000000000',
        }),
        pino(8 * 60_000, {
          level: 50,
          req: { id: UUID, url: '/api/v1/guests?email=guest@example.com&phone=+380501234567' },
          err: { type: 'RangeError', ...secret },
          msg: 'request errored',
        }),
        line(7 * 60_000, '{"level":60,"err":{"type":"Bad\\"Type","code":"Fine"},"msg":"fatal"}'),
        pino(6 * 60_000, {
          level: 50,
          err: { type: 'zz-secret-type guest@example.com', code: 'zz-secret-code' },
          msg: 'Unhandled error',
        }),
      ];
      w.logs.api!.out!.push(...errors);
      w.logs.worker!.out!.push(
        pino(5 * 60_000, {
          level: 50,
          queue: 'mail',
          job: 'zz-secret-job-name',
          id: 'zz-secret-job-id',
          err: { type: 'Error', code: 'ECONNREFUSED', ...secret },
          msg: 'Job failed',
        }),
      );
      w.logs.web!.err = [
        line(4 * 60_000, 'Error: zz-secret guest@example.com'),
        line(4 * 60_000, '    at zz-secret (file.js:1:1)'),
      ];
      const result = await sandbox(w).then((box) => box.run());
      expect(result.code).toBe(1);
      expect(result.stdout).toMatch(/^WARN api: 13 error lines$/m);
      expect(result.stdout).toMatch(/^WARN worker: 1 error line$/m);
      expect(result.stdout).toMatch(/^WARN web: 1 error line$/m);
      const listed = result.stdout.split('\n').filter((text) => /^- +\d{4}-\d\d-\d\d /.test(text));
      expect(listed).toHaveLength(10);
      for (const text of listed) {
        expect(text).toMatch(
          /^- {4}\d{4}-\d\d-\d\d \d\d:\d\d:\d\dZ (api|worker|web) ([A-Za-z][A-Za-z0-9_]*|-) ([0-9a-f-]{36}|-)$/,
        );
      }
      expect(listed.at(-1)).toMatch(/ worker ECONNREFUSED -$/);
      expect(listed.at(-2)).toMatch(/ api - -$/);
      expect(listed.at(-3)).toMatch(/ api Fine -$/);
      expect(listed.at(-4)).toMatch(new RegExp(` api RangeError ${UUID}$`));
      expect(listed.at(-5)).toMatch(/ api TypeError -$/);
      expect(listed.at(-6)).toMatch(new RegExp(` api P2002 ${UUID}$`));
      expect(result.stdout).not.toContain('Injected');
      for (const value of STRIKING) expect(result.stdout + result.stderr).not.toContain(value);
    });

    it('counts slow queries and shows the five slowest, as information', async () => {
      const w = world();
      const slow = (ms: number, query: string) =>
        pino(HOUR, { level: 40, query, ms, reqId: UUID, msg: 'Slow query' });
      w.logs.api!.out!.push(
        slow(700, 'Guest.findMany'),
        slow(5200, 'lock:Studio'),
        slow(900, 'select:FloorPlan'),
        slow(650, 'raw-unsafe'),
        slow(9100, 'zz-secret guest@example.com'),
        pino(HOUR, { level: 40, skipped: 12, msg: 'Slow queries left out' }),
      );
      w.logs.worker!.out!.push(slow(1800, 'Wedding.update'), slow(510, '$transaction'));
      const result = await sandbox(w).then((box) => box.run());
      await expectAllWell(result);
      const section = result.stdout.split('-- slow queries of 24 hours\n')[1]!.split('\n-- ')[0]!;
      expect(section.split('\n')).toEqual([
        '-    7 slow queries (api 5, worker 2; 12 more left out by the log limit)',
        '-    9100 ms -',
        '-    5200 ms lock:Studio',
        '-    1800 ms Wedding.update',
        '-    900 ms select:FloorPlan',
        '-    700 ms Guest.findMany',
        '-    2 more not shown',
      ]);
    });

    it('keeps settings, urls, job ids, container settings and tool errors out of the output', async () => {
      const w = world();
      w.settings = ['SMTP_URL=smtp://zz-secret:guest@example.com', 'ADMIN_PHONE=+380501234567'];
      w.redis['LLEN wp:ai:wait'] = '1';
      w.redis['LLEN wp:ai:active'] = '1';
      w.redis['LINDEX wp:ai:wait -1'] = 'zz-secret-job-1';
      w.redis['HGET wp:ai:zz-secret-job-1 data'] = '{"email":"guest@example.com"}';
      w.redis['HGET wp:ai:zz-secret-job-1 timestamp'] = String(Date.now() - 60_000);
      w.logs.api!.out!.push(
        pino(60_000, {
          level: 50,
          err: { type: 'Error', message: 'BEGIN PRIVATE KEY' },
          msg: 'zz-secret',
        }),
      );
      const box = await sandbox(w);
      const result = await box.run();
      expect(result.code).toBe(1);
      for (const value of [...STRIKING, box.root])
        expect(result.stdout + result.stderr).not.toContain(value);
      expect((await box.calls('redis')).join('\n')).not.toMatch(
        / data$|opts|stacktrace|failedReason/,
      );
    });

    it.skipIf(process.getuid?.() === 0)(
      'says what it cannot read without the settings and guesses no project',
      async () => {
        const box = await sandbox(world());
        await chmod(box.envFile, 0);
        const result = await box.run();
        expect(result.code).toBe(2);
        expect(result.stdout).toMatch(
          /^\? +release: the settings file cannot be read: run with sudo$/m,
        );
        expect(result.stdout).toMatch(
          /^\? +containers: the settings file cannot be read: run with sudo$/m,
        );
        expect(result.stdout).toMatch(/^ok +disk of the project: /m);
        expect(result.stdout).toMatch(/run it with sudo\.$/m);
        expect(await box.calls('docker')).not.toContainEqual(
          expect.stringMatching(/^(ps|logs|exec)/),
        );
      },
    );

    it('says so when there is no settings file', async () => {
      const box = await sandbox(world());
      await rm(box.envFile);
      const result = await box.run();
      expect(result.code).toBe(2);
      expect(result.stdout).toMatch(/^\? +release: there is no settings file/m);
    });

    const parts: Record<string, RegExp> = {
      docker: /^\? +containers: /m,
      systemctl: /^\? +the nightly backup run: /m,
      journalctl: /^\? +the output of the last run: /m,
      df: /^\? +disk of the project: /m,
      pgrep: /^\? +whether a release or rollback runs now: /m,
    };
    const cases = Object.keys(parts).flatMap((tool) =>
      ['missing', 'fail', 'hang'].map((mode) => [tool, mode] as const),
    );

    it.each(cases)('says ? when %s is %s, never ok or a number', async (tool, mode) => {
      const w = world();
      w.modes[tool] = mode;
      const box = await sandbox(w);
      const result = await box.run({ STATUS_LIMIT_CAP: '1' });
      expect(result.stdout).toMatch(parts[tool]!);
      expect(problems(result.stdout).filter((text) => !text.startsWith('? '))).toEqual([]);
      expect(result.code).toBe((await hostWarns()) ? 1 : 2);
      expect(result.seconds).toBeLessThan(25);
      for (const value of STRIKING) expect(result.stdout + result.stderr).not.toContain(value);
      if (tool === 'docker') {
        expect(result.stdout).not.toMatch(
          /^ok +(api|worker|web|redis|postgres|caddy|mail|cron|memory)/m,
        );
        expect(result.stdout).not.toMatch(/error lines|slow queries \(/);
        // After Docker hung once, nothing waits for it again.
        if (mode === 'hang') expect(await box.calls('docker')).toHaveLength(1);
      }
      if (tool === 'journalctl') expect(result.stdout).not.toMatch(/the last run wrote/);
    });

    it('says ? for the logs without jq and reads the rest', async () => {
      const box = await sandbox(world());
      await rm(join(box.root, 'sys', 'jq'));
      const result = await box.run();
      expect(result.code).toBe((await hostWarns()) ? 1 : 2);
      for (const service of ['api', 'worker', 'web', 'postgres', 'redis', 'caddy'])
        expect(result.stdout).toContain(`?    ${service}: jq is not installed`);
      expect(result.stdout).toContain(`ok   current release ${TAG}`);
    });

    it('loses only the broken line of a log', async () => {
      const w = world();
      w.logs.api!.out!.push(
        line(3 * 60_000, '{"level":50,"err":{"code":"Broken'),
        pino(2 * 60_000, {
          level: 50,
          reqId: UUID,
          err: { code: 'P2025' },
          msg: 'Unhandled error',
        }),
        line(90_000, '{"level":40,"msg":"Slow query","ms":'),
        pino(60_000, { level: 40, query: 'Guest.findMany', ms: 640, msg: 'Slow query' }),
      );
      const result = await sandbox(w).then((box) => box.run());
      expect(result.stdout).toMatch(/^WARN api: 2 error lines$/m);
      expect(result.stdout).toMatch(/ api - -\n.* api P2025 [0-9a-f-]{36}$/m);
      expect(result.stdout).toMatch(/^- +1 slow query \(api 1, worker 0\)$/m);
      expect(result.stdout).toMatch(/^- +640 ms Guest\.findMany$/m);
    });

    it('says ? when the journal of the last run is empty', async () => {
      const w = world();
      w.journal = [];
      const result = await sandbox(w).then((box) => box.run());
      expect(result.stdout).toMatch(/^\? +the output of the last run: the journal shows nothing/m);
      expect(result.code).toBe((await hostWarns()) ? 1 : 2);
    });

    it('says "at least" when a log was cut by the time limit', async () => {
      const w = world();
      w.logs.api!.out!.push(
        pino(60_000, { level: 50, err: { type: 'Error' }, msg: 'Unhandled error' }),
      );
      w.logs.api!.hang = true;
      const result = await sandbox(w).then((box) => box.run({ STATUS_LIMIT_CAP: '2' }));
      expect(result.stdout).toMatch(/^WARN api: at least 1 error line$/m);
      expect(result.stdout).toMatch(/^ok +worker: 0 error lines$/m);
    });

    it('says ? for a log that gives nothing before the time limit', async () => {
      const w = world();
      w.logs.worker = { hang: true };
      const box = await sandbox(w);
      const result = await box.run({ STATUS_LIMIT_CAP: '1' });
      expect(result.stdout).toMatch(/^\? +worker: Docker did not answer in time$/m);
      expect(result.stdout).not.toMatch(/^ok +worker: /m);
      expect(result.stdout).toMatch(/^\? +web: Docker did not answer before$/m);
    });
  },
);
