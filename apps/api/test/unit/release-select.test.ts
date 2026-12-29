import { existsSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { fromRoot } from '@wp/config/paths';
import { afterEach, describe, expect, it } from 'vitest';
import {
  checks,
  github,
  legacyJobs,
  proof,
  pushJobs,
  release,
  repository,
  runner,
  second,
} from './script-fixtures.js';

const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

async function fixture() {
  const box = await runner(dirs);
  const api = await github(box);
  const output = async () => (existsSync(box.path('output')) ? await box.read('output') : '');
  const select = async (env: NodeJS.ProcessEnv = {}) => {
    await rm(box.path('output'), { force: true });
    return box.exec(fromRoot('scripts/deploy/select-release.sh'), {
      RELEASE: release,
      ROLLBACK_TO: '',
      ...env,
    });
  };
  const manifest = async () => {
    const line = (await output()).split('\n').find((entry) => entry.startsWith('manifest='));
    return line && JSON.parse(line.slice('manifest='.length));
  };
  const build = async (env: NodeJS.ProcessEnv = {}) => {
    await rm(box.path('output'), { force: true });
    return box.exec(fromRoot('scripts/deploy/needs-build.sh'), {
      GITHUB_EVENT_NAME: 'push',
      GITHUB_SHA: release,
      ...env,
    });
  };
  return { ...box, ...api, select, manifest, output, build };
}

describe('the proof of a release', { timeout: 30_000 }, () => {
  it('accepts a push run whose attempt passed the stack test and hands on its manifest', async () => {
    const box = await fixture();
    const result = await box.select();
    expect(result.ok, result.output).toBe(true);
    expect(await box.manifest()).toEqual(proof());
    const summary = await box.read('summary');
    expect(summary).toContain('Deploy `' + release + '`');
    expect(summary).toContain('actions/runs/71/attempts/2');
    const calls = await box.read('calls');
    expect(calls).toContain(
      `actions/workflows/deploy.yml/runs?branch=main&head_sha=${release}&event=push&per_page=100 --paginate --slurp`,
    );
    expect(calls).not.toContain('status=');
    expect(calls).toContain('actions/runs/71/artifacts?per_page=100 --paginate --slurp');
  });

  it.each([
    ['no run', { workflow_runs: [] }],
    ['a pull request', { event: 'pull_request' }],
    ['a manual run', { event: 'workflow_dispatch' }],
    ['another branch', { head_branch: 'feature' }],
    ['another commit', { head_sha: second }],
    ['a fork', { head_repository: { id: 15 } }],
    ['another repository', { repository: { id: 15 } }],
    ['another workflow', { path: '.github/workflows/production.yml' }],
  ])('refuses %s', async (_, fields) => {
    const box = await fixture();
    await box.json(
      'actions-workflows-deploy.yml-runs-push',
      'workflow_runs' in fields ? fields : { workflow_runs: [{ ...box.run, ...fields }] },
    );
    const result = await box.select();
    expect(result.ok).toBe(false);
    expect(result.output).toContain('has no unexpired proof');
    expect(await box.manifest()).toBeUndefined();
  });

  type Change = { attempt?: object; stack?: object; names?: string[] };
  it.each<[string, Change]>([
    ['a failed check', { attempt: { conclusion: 'failure' } }],
    ['an attempt still running', { attempt: { status: 'in_progress', conclusion: null } }],
    ['an attempt of another run', { attempt: { id: 72 } }],
    ['an attempt of another commit', { attempt: { head_sha: second } }],
    ['another attempt number', { attempt: { run_attempt: 1 } }],
    ['a failed stack job', { stack: { conclusion: 'failure' } }],
    ['a skipped stack job', { stack: { conclusion: 'skipped' } }],
    ['a stack job of another attempt', { stack: { run_attempt: 1 } }],
    ['an old stand deployment', { names: legacyJobs }],
  ])('refuses %s', async (_, change) => {
    const box = await fixture();
    await box.json('actions-runs-71-attempts-2', box.attempt(2, change.attempt));
    await box.json('actions-runs-71-attempts-2-jobs', {
      jobs: box
        .jobs(2, change.names)
        .map((job) => (job.name === 'stack' ? { ...job, ...change.stack } : job)),
    });
    const result = await box.select();
    expect(result.ok).toBe(false);
    expect(result.output).toContain('has no unexpired proof');
    expect(await box.read('calls')).not.toContain('/zip');
  });

  it.each([
    ['expired', [{ expired: true }]],
    ['of another run', [{ workflow_run: { id: 72 } }]],
    ['named for another commit', [{ name: `release-${second}-71-2` }]],
    ['named twice', [{}, { id: 34 }]],
  ])('refuses an artifact %s', async (_, changes) => {
    const box = await fixture();
    await box.json('actions-runs-71-artifacts', {
      artifacts: changes.map((fields) => ({ ...box.artifact(), ...fields })),
    });
    expect((await box.select()).ok).toBe(false);
  });

  it('keeps an earlier proven attempt when a later one failed, newest artifact first', async () => {
    const box = await fixture();
    await box.json('actions-runs-71-artifacts', { artifacts: [box.artifact(1, 31)] });
    await box.json('actions-runs-71-artifacts.2', { artifacts: [box.artifact(3, 35)] });
    await box.json('actions-runs-71-attempts-1', box.attempt(1));
    await box.json('actions-runs-71-attempts-1-jobs', { jobs: box.jobs(1) });
    await box.json('actions-runs-71-attempts-3', box.attempt(3, { conclusion: 'failure' }));
    await box.json('actions-runs-71-attempts-3-jobs', { jobs: box.jobs(3) });
    await box.zip({ ...proof(), run_attempt: '1' }, 31);
    const result = await box.select();
    expect(result.ok, result.output).toBe(true);
    expect((await box.manifest()).run_attempt).toBe('1');
    expect(await box.read('summary')).toContain('attempts/1');
    expect(await box.read('calls')).toMatch(/attempts\/3\n[\s\S]*attempts\/1\n/);
  });

  it('accepts a re-run of the stack job alone and refuses a manifest of a later attempt', async () => {
    const box = await fixture();
    await box.zip({ ...proof(), run_attempt: '1' });
    expect((await box.select()).ok).toBe(true);
    expect((await box.manifest()).run_attempt).toBe('1');
    await box.zip({ ...proof(), run_attempt: '3' });
    const later = await box.select();
    expect(later.ok).toBe(false);
    expect(later.output).toContain('names a later attempt');
    expect(await box.manifest()).toBeUndefined();
  });

  it.each([
    ['another run', { run_id: '72' }],
    ['another commit', { sha: second }],
    ['an open schema', { extra: true }],
  ])('fails on a proof archive of %s', async (_, fields) => {
    const box = await fixture();
    await box.zip({ ...proof(), ...fields });
    const result = await box.select();
    expect(result.ok).toBe(false);
    expect(result.output).toContain('does not match its run');
  });

  // A failed read must never look like "no proof": that would rebuild a release or hide one.
  it.each([
    ['actions-workflows-deploy.yml-runs-push', 'actions/workflows/deploy.yml/runs'],
    ['actions-runs-71-artifacts', 'actions/runs/71/artifacts'],
    ['actions-runs-71-attempts-2', 'actions/runs/71/attempts/2'],
    ['actions-runs-71-attempts-2-jobs', 'actions/runs/71/attempts/2/jobs'],
    ['actions-artifacts-33-zip', 'actions/artifacts/33/zip'],
  ])('names the missing right when reading %s fails', async (file, path) => {
    const box = await fixture();
    await rm(box.path('api/' + file));
    const result = await box.select();
    expect(result.ok).toBe(false);
    expect(result.output).toContain(`could not read ${path}. The job token needs actions: read`);
    expect(result.output).not.toContain('no unexpired proof');
    expect(await box.manifest()).toBeUndefined();
    const build = await box.build();
    expect(build.ok).toBe(false);
    expect(build.output).toContain('The job token needs actions: read');
    expect(await box.output()).toBe('');
  });
});

describe('a manual run of Check and deploy', { timeout: 30_000 }, () => {
  it.each([
    [{ GITHUB_EVENT_NAME: 'push' }, 'start a new run'],
    [{ GITHUB_REF: 'refs/heads/feature' }, 'start a new run'],
    [{ GITHUB_RUN_ATTEMPT: '2' }, 'start a new run'],
    [{ RELEASE: '', ROLLBACK_TO: '' }, 'enter the full SHA'],
    [{ ROLLBACK_TO: release }, 'only one of'],
    [{ RELEASE: release.slice(0, 7) }, 'full lowercase'],
    [{ RELEASE: release.toUpperCase() }, 'full lowercase'],
    [{ RELEASE: release + '\n' + second }, 'full lowercase'],
    [{ RELEASE: ' ' + release }, 'full lowercase'],
    [{ RELEASE: '', ROLLBACK_TO: '$(touch bad)' }, 'full lowercase'],
  ])('refuses %j before reading GitHub', async (env, message) => {
    const box = await fixture();
    const result = await box.select(env);
    expect(result.ok).toBe(false);
    expect(result.output).toContain(message);
    expect(await box.read('calls')).toBe('');
    expect(existsSync(box.path('bad'))).toBe(false);
  });

  it('refuses a commit outside main for both operations', async () => {
    const box = await fixture();
    await box.json('compare-' + release + '...main', {
      base_commit: { sha: release },
      status: 'diverged',
    });
    for (const env of [{}, { RELEASE: '', ROLLBACK_TO: release }]) {
      const result = await box.select(env);
      expect(result.ok).toBe(false);
      expect(result.output).toContain('is not a commit of main');
    }
    await rm(box.path('api/compare-' + release + '...main'));
    const failed = await box.select();
    expect(failed.output).toContain('The job token needs contents: read');
  });

  describe('rolls back', () => {
    type Job = { name: string; conclusion: string; run_attempt: number; started_at?: string };
    const rollback = { RELEASE: '', ROLLBACK_TO: release };
    // Attempt n starts at minute 0 of day n, its own jobs a minute later. A job that a re-run did
    // not run again is listed under the new attempt as GitHub does: with its old start.
    const start = (n: number, minute = 0) => `2026-12-0${n}T00:0${minute}:00Z`;
    // Each attempt concluded with success unless `attempts` says otherwise, keyed
    // "<run>/<attempt>". Every attempt has its own listing of jobs.
    async function ran(
      runs: { id: number; event: string; head_sha?: string }[],
      jobs: Job[][],
      attempts: Record<string, object> = {},
    ) {
      const box = await fixture();
      await box.json('actions-workflows-deploy.yml-runs', {
        workflow_runs: runs.map((fields) => ({ ...box.run, ...fields })),
      });
      for (const [i, fields] of runs.entries()) {
        const { id } = fields;
        const listed = jobs[i]!.map((job) => ({
          started_at: start(job.run_attempt, 1),
          ...job,
          status: 'completed',
          run_id: id,
        }));
        await box.json(`actions-runs-${id}-jobs`, { jobs: listed });
        for (const n of new Set(listed.map((job) => job.run_attempt))) {
          await box.json(
            `actions-runs-${id}-attempts-${n}`,
            box.attempt(n, { ...fields, run_started_at: start(n), ...attempts[`${id}/${n}`] }),
          );
          await box.json(`actions-runs-${id}-attempts-${n}-jobs`, {
            jobs: listed.filter((job) => job.run_attempt === n),
          });
        }
      }
      return box;
    }
    // Attempt n of a push run as GitHub lists it: every job, also one whose `if:` was false or whose
    // needs did not pass, as skipped. `set` gives a job another conclusion. `kept` names the jobs a
    // re-run of the failed ones did not run again, with the attempt they ran in.
    function listing(
      old: boolean,
      n: number,
      set: Record<string, string> = {},
      kept: Record<string, number> = {},
    ): Job[] {
      const jobs: Job[] = [];
      const add = (name: string, otherwise: string) => {
        const conclusion = set[name] ?? otherwise;
        const from = kept[name];
        jobs.push({
          name,
          conclusion,
          run_attempt: n,
          ...(from ? { started_at: start(from, 1) } : {}),
        });
        return conclusion === 'success';
      };
      const checked = checks.map((name) => add(name, 'success')).every(Boolean);
      const built = add('images', checked ? 'success' : 'skipped');
      if (!old) {
        add('stack', built ? 'success' : 'skipped');
        add('select', 'skipped');
        add('deploy', 'skipped');
      } else if (add('deploy', built ? 'success' : 'skipped')) {
        for (const name of legacyJobs.slice(checks.length + 2)) add(name, 'success');
      } else add('remove old images (${{ matrix.image }})', 'skipped');
      return jobs;
    }
    // Today's deploy.yml and the old one, which deployed after images and cleaned up after deploy.
    const today = (n: number, set?: Record<string, string>, kept?: Record<string, number>) =>
      listing(false, n, set, kept);
    const old = (n: number, set?: Record<string, string>, kept?: Record<string, number>) =>
      listing(true, n, set, kept);
    const from = (n: number, names: string[]) => Object.fromEntries(names.map((name) => [name, n]));
    // The stack test failed and the re-run of the failed jobs ran it alone.
    const tested = [
      ...today(1, { stack: 'failure' }),
      ...today(2, {}, from(1, [...checks, 'images', 'select', 'deploy'])),
    ];

    it('to a release tested in its first attempt, every job of the run listed', async () => {
      const box = await ran([{ id: 71, event: 'push' }], [today(1)]);
      const result = await box.select(rollback);
      expect(result.ok, result.output).toBe(true);
      expect(await box.read('summary')).toContain('built in [run 71]');
      const calls = await box.read('calls');
      expect(calls).toContain('actions/runs/71/attempts/1\n');
      // Not the rule of the old workflow, which reads the jobs of each attempt.
      expect(calls).not.toContain('/attempts/1/jobs');
    });

    it('after a re-run of the stack job alone, without its proof or a manifest', async () => {
      const box = await ran([{ id: 71, event: 'push' }], [tested], {
        '71/1': { conclusion: 'failure' },
      });
      await box.json('actions-runs-71-artifacts', {
        artifacts: [{ ...box.artifact(), expired: true }],
      });
      const result = await box.select(rollback);
      expect(result.ok, result.output).toBe(true);
      expect(await box.output()).toBe('');
      expect(await box.read('summary')).toContain(
        'Roll back to `' + release + '`, built in [run 71](https://github.com/' + repository,
      );
      const calls = await box.read('calls');
      expect(calls).toContain(
        `actions/workflows/deploy.yml/runs?branch=main&head_sha=${release}&per_page=100 --paginate --slurp`,
      );
      expect(calls).toContain('actions/runs/71/jobs?filter=all&per_page=100');
      expect(calls).not.toContain('/artifacts');
      // Only the attempt of the stack job that passed, not the failed one.
      expect(calls).toContain('actions/runs/71/attempts/2\n');
      expect(calls).not.toContain('/attempts/1');
      expect(calls).not.toContain('/attempts/2/jobs');
      // The expired proof still keeps the release from being deployed again.
      const deploy = await box.select();
      expect(deploy.ok).toBe(false);
      expect(deploy.output).toContain('has no unexpired proof');
    });

    const built = [...checks, 'images'];

    it('to one made before manual releases: images and deploy, over all attempts', async () => {
      // The deploy failed and was run again alone: it put the images of attempt 1 on the site.
      const box = await ran(
        [{ id: 60, event: 'workflow_dispatch' }],
        [[...old(1, { deploy: 'failure' }), ...old(2, {}, from(1, built))]],
        { '60/1': { conclusion: 'failure' } },
      );
      await box.json('actions-workflows-deploy.yml-runs-push', { workflow_runs: [] });
      const result = await box.select(rollback);
      expect(result.ok, result.output).toBe(true);
      expect(await box.read('summary')).toContain('built in [run 60]');
      const calls = await box.read('calls');
      for (const n of [1, 2]) expect(calls).toContain(`actions/runs/60/attempts/${n}/jobs`);
      // The legacy rule never makes a release deployable.
      expect((await box.select()).ok).toBe(false);
    });

    // As run 52440154809 lists them: e2e failed, so images and deploy were skipped; the re-run of
    // the failed jobs ran them, the checks that passed are listed again with their old start.
    it('to one whose second attempt built and deployed it after failed checks', async () => {
      const box = await ran(
        [{ id: 52, event: 'push' }],
        [
          [
            ...old(1, { 'check (e2e)': 'failure' }),
            ...old(2, {}, from(1, ['check (code)', 'check (api)'])),
          ],
        ],
        { '52/1': { conclusion: 'failure' } },
      );
      const result = await box.select(rollback);
      expect(result.ok, result.output).toBe(true);
      expect(await box.read('summary')).toContain('built in [run 52]');
    });

    it.each<[string, Job[]]>([
      ['a re-run of other jobs alone', [...old(1), ...old(2, {}, from(1, [...built, 'deploy']))]],
      ['images built again and deployed', [...old(1, { deploy: 'failure' }), ...old(2)]],
      [
        'its deploy run again alone and failed',
        [...old(1), ...old(2, { deploy: 'failure' }, from(1, built))],
      ],
      // Skipped jobs carry a start of their own attempt; they built nothing.
      ['an attempt whose checks failed', [...old(1), ...old(2, { 'check (e2e)': 'failure' })]],
    ])('to one made before manual releases after %s', async (_, jobs) => {
      const box = await ran([{ id: 61, event: 'push' }], [jobs]);
      const result = await box.select(rollback);
      expect(result.ok, result.output).toBe(true);
      expect(await box.read('summary')).toContain('built in [run 61]');
    });

    // The tag then names bytes that never ran on the site.
    it.each<[string, Job[]]>([
      ['built again without a deploy', [...old(1), ...old(2, { deploy: 'failure' })]],
      ['a failed build after it', [...old(1), ...old(2, { images: 'failure' })]],
      ['a cancelled build after it', [...old(1), ...old(2, { images: 'cancelled' })]],
      [
        'deployed later only from a build that was replaced',
        [
          ...old(1, { deploy: 'failure' }),
          ...old(2, { deploy: 'failure' }, from(1, checks)),
          ...old(3, { deploy: 'cancelled' }, { ...from(1, checks), images: 2 }),
        ],
      ],
      // Without a start a later images job may have built: it counts as a build.
      [
        'run again with a failed deploy, its images listed without a start',
        [
          ...old(1),
          ...old(2, { deploy: 'failure' }, from(1, built)).map((job) =>
            job.name === 'images' ? { ...job, started_at: undefined } : job,
          ),
        ],
      ],
    ])('never to one made before manual releases that was %s', async (_, jobs) => {
      const box = await ran([{ id: 62, event: 'push' }], [jobs]);
      const result = await box.select(rollback);
      expect(result.ok).toBe(false);
      expect(result.output).toContain('was never released');
    });

    it.each([
      ['actions-runs-63-attempts-1', 'actions/runs/63/attempts/1'],
      ['actions-runs-63-attempts-2-jobs', 'actions/runs/63/attempts/2/jobs'],
    ])('fails, not refuses, when reading %s of an old release fails', async (file, path) => {
      const box = await ran(
        [{ id: 63, event: 'push' }],
        [[...old(1, { deploy: 'failure' }), ...old(2, {}, from(1, built))]],
      );
      await rm(box.path('api/' + file));
      const result = await box.select(rollback);
      expect(result.ok).toBe(false);
      expect(result.output).toContain(`could not read ${path}. The job token needs actions: read`);
      expect(result.output).not.toContain('never released');
    });

    // A failed or cancelled attempt leaves no proof, so the next one builds again: the tag may
    // then name other bytes than the ones that passed.
    it('never by a stack test whose attempt did not conclude with success', async () => {
      const box = await ran(
        [{ id: 71, event: 'push' }],
        [[...today(1), ...today(2, { stack: 'failure' })]],
        { '71/1': { conclusion: 'cancelled' }, '71/2': { conclusion: 'failure' } },
      );
      const result = await box.select(rollback);
      expect(result.ok).toBe(false);
      expect(result.output).toContain('was never released');
      expect(await box.read('calls')).toContain('actions/runs/71/attempts/1\n');
    });

    // The images job found the proof of attempt 1: it built nothing and the stack job was skipped.
    it('still after a later re-run that built nothing', async () => {
      const box = await ran(
        [{ id: 71, event: 'push' }],
        [[...today(1), ...today(2, { stack: 'skipped' })]],
      );
      const result = await box.select(rollback);
      expect(result.ok, result.output).toBe(true);
      expect(await box.read('summary')).toContain('built in [run 71]');
      expect(await box.read('calls')).toContain('actions/runs/71/attempts/1\n');
    });

    it('to the newest run that qualifies, past one that does not', async () => {
      const box = await ran(
        [
          { id: 60, event: 'push' },
          { id: 90, event: 'push' },
        ],
        [tested, today(1, { stack: 'failure' })],
        { '90/1': { conclusion: 'failure' } },
      );
      const result = await box.select(rollback);
      expect(result.ok, result.output).toBe(true);
      expect(await box.read('summary')).toContain('built in [run 60]');
      expect(await box.read('calls')).toMatch(/runs\/90\/jobs[\s\S]*runs\/60\/jobs/);
    });

    it.each<[string, Job[]]>([
      ['a failed stack test', today(1, { stack: 'failure' })],
      ['a failed check, so images and stack skipped', today(1, { 'check (e2e)': 'failure' })],
      ['a stack test without images', today(1, { images: 'skipped', stack: 'success' })],
      ['an old build whose deploy failed', old(1, { deploy: 'failure' })],
      ['an old deploy without images', old(1, { images: 'skipped', deploy: 'success' })],
      ['an old cancelled deploy', old(1, { deploy: 'cancelled' })],
      ['no jobs', []],
    ])('never to a release with %s', async (_, jobs) => {
      const box = await ran([{ id: 71, event: 'push' }], [jobs]);
      const result = await box.select(rollback);
      expect(result.ok).toBe(false);
      expect(result.output).toContain('was never released');
    });

    // Today's manual run deploys a release it did not build: its images job is skipped.
    it.each([
      ['of this commit', release],
      ['of the head of main', second],
    ])('never on the strength of a manual run %s alone', async (_, head) => {
      const skipped = ['check (${{ matrix.name }})', 'images', 'stack'];
      const box = await ran(
        [{ id: 84, event: 'workflow_dispatch', head_sha: head }],
        [
          [
            ...skipped.map((name) => ({ name, conclusion: 'skipped', run_attempt: 1 })),
            { name: 'select', conclusion: 'success', run_attempt: 1 },
            { name: 'deploy', conclusion: 'success', run_attempt: 1 },
          ],
        ],
      );
      const result = await box.select(rollback);
      expect(result.ok).toBe(false);
      expect(result.output).toContain('was never released');
    });

    it.each([
      ['actions-workflows-deploy.yml-runs', 'actions/workflows/deploy.yml/runs'],
      ['actions-runs-71-jobs', 'actions/runs/71/jobs'],
      ['actions-runs-71-attempts-2', 'actions/runs/71/attempts/2'],
    ])('fails, not refuses, when reading %s fails', async (file, path) => {
      const box = await ran([{ id: 71, event: 'push' }], [tested]);
      await rm(box.path('api/' + file));
      const result = await box.select(rollback);
      expect(result.ok).toBe(false);
      expect(result.output).toContain(`could not read ${path}. The job token needs actions: read`);
      expect(result.output).not.toContain('never released');
      expect(existsSync(box.path('summary'))).toBe(false);
    });
  });
});

describe('a second build of a tested commit', { timeout: 30_000 }, () => {
  it('is skipped with the reason in the summary, and a new commit is built', async () => {
    const box = await fixture();
    const skipped = await box.build();
    expect(skipped.ok, skipped.output).toBe(true);
    expect(await box.output()).toBe('build=false\n');
    expect(await box.read('summary')).toContain('already built and tested in [attempt 2]');
    await box.json('actions-workflows-deploy.yml-runs-push', { workflow_runs: [] });
    const built = await box.build();
    expect(built.ok, built.output).toBe(true);
    expect(await box.output()).toBe('build=true\n');
    // A first attempt has no earlier one to ask about.
    expect(await box.read('calls')).not.toContain('actions/runs/83/jobs');
  });

  // Attempt 1 of push run 83 built `release` and passed the stack test, then its proof was
  // deleted by hand. The last attempt re-runs all jobs: its images job runs, the stack job after it
  // is not listed yet. `between` attempts re-ran all jobs too and built nothing.
  async function deleted(stack: object = {}, between = 0) {
    const box = await fixture();
    const last = 2 + between;
    const run = { ...box.run, id: 83, run_attempt: last };
    for (const key of [
      'actions-workflows-deploy.yml-runs-push',
      'actions-workflows-deploy.yml-runs',
    ])
      await box.json(key, { workflow_runs: [run] });
    await box.json('actions-runs-83-artifacts', { artifacts: [] });
    await box.json('actions-runs-83-attempts-1', { ...run, run_attempt: 1 });
    const job = (name: string, n: number, fields: object = {}) => ({
      name,
      status: 'completed',
      conclusion: 'success',
      run_id: 83,
      run_attempt: n,
      ...fields,
    });
    const skipped = { conclusion: 'skipped' };
    const idle = (n: number) => [job('select', n, skipped), job('deploy', n, skipped)];
    await box.json('actions-runs-83-jobs', {
      jobs: [
        ...pushJobs.map((name) => job(name, 1, name === 'stack' ? stack : {})),
        ...idle(1),
        ...Array.from({ length: between }, (_, i) => [
          ...[...checks, 'images'].map((name) => job(name, 2 + i)),
          job('stack', 2 + i, skipped),
          ...idle(2 + i),
        ]).flat(),
        ...checks.map((name) => job(name, last)),
        job('images', last, { status: 'in_progress', conclusion: null }),
        ...idle(last),
      ],
    });
    const again = { GITHUB_RUN_ID: '83', GITHUB_RUN_ATTEMPT: String(last) };
    return { ...box, again };
  }

  it('is skipped after an earlier attempt passed the stack test, even without its proof', async () => {
    const box = await deleted();
    const result = await box.build(box.again);
    expect(result.ok, result.output).toBe(true);
    expect(await box.output()).toBe('build=false\n');
    const summary = await box.read('summary');
    expect(summary).toContain('passed the stack test in [attempt 1]');
    expect(summary).toContain('actions/runs/83/attempts/1');
    expect(summary).toContain('its proof is gone');
    expect(summary).toContain('cannot be put on the site, a rollback to it still works');
    // No new proof: the release stays impossible, the rollback possible.
    const deploy = await box.select();
    expect(deploy.ok).toBe(false);
    expect(deploy.output).toContain('has no unexpired proof');
    const rollback = await box.select({ RELEASE: '', ROLLBACK_TO: release });
    expect(rollback.ok, rollback.output).toBe(true);
    expect(await box.read('summary')).toContain('built in [run 83]');
  });

  it('is still skipped after a re-run between that built nothing and skipped the stack job', async () => {
    const box = await deleted({}, 1);
    const result = await box.build(box.again);
    expect(result.ok, result.output).toBe(true);
    expect(await box.output()).toBe('build=false\n');
    expect(await box.read('summary')).toContain('passed the stack test in [attempt 1]');
  });

  it.each([
    ['failed', { conclusion: 'failure' }],
    ['was skipped', { conclusion: 'skipped' }],
    ['belongs to this attempt', { run_attempt: 2 }],
    ['belongs to another run', { run_id: 84 }],
  ])('is built when the earlier stack test %s', async (_, stack) => {
    const box = await deleted(stack);
    const result = await box.build(box.again);
    expect(result.ok, result.output).toBe(true);
    expect(await box.output()).toBe('build=true\n');
  });

  it('fails, never builds, when the jobs of the run cannot be read', async () => {
    const box = await deleted();
    await rm(box.path('api/actions-runs-83-jobs'));
    const result = await box.build(box.again);
    expect(result.ok).toBe(false);
    expect(result.output).toContain(
      'could not read actions/runs/83/jobs. The job token needs actions: read',
    );
    expect(await box.output()).toBe('');
  });
});
