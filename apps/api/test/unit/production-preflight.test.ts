import { existsSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { fromRoot } from '@wp/config/paths';
import { afterEach, describe, expect, it } from 'vitest';
import { github, legacyJobs, proof, release, runner, second, services } from './script-fixtures.js';

const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

const files = {
  compare: 'compare-' + release + '...main',
  environment: 'environments-production',
  branches: 'environments-production-deployment-branch-policies',
  runs: 'actions-workflows-deploy.yml-runs-push',
  artifacts: 'actions-runs-71-artifacts',
  attempt: 'actions-runs-71-attempts-2',
  jobs: 'actions-runs-71-attempts-2-jobs',
  'proof.zip': 'actions-artifacts-33-zip',
  approvals: 'actions-runs-83-approvals',
};

async function fixture() {
  const box = await runner(dirs);
  const api = await github(box);
  const environment = {
    id: 8,
    name: 'production',
    deployment_branch_policy: { protected_branches: false, custom_branch_policies: true },
    protection_rules: [
      { type: 'required_reviewers', reviewers: [{ type: 'User', reviewer: { id: 12 } }] },
    ],
  };
  const json = (file: keyof typeof files, value: unknown) => api.json(files[file], value);
  await json('environment', environment);
  await json('branches', { total_count: 1, branch_policies: [{ type: 'branch', name: 'main' }] });
  await json('approvals', [{ state: 'approved', environments: [environment], user: { id: 12 } }]);
  const check = (env = {}, args: string[] = []) =>
    box.exec(fromRoot('scripts/deploy/preflight.sh'), env, args);
  const remove = (file: keyof typeof files) => rm(box.path('api/' + files[file]));
  return { ...box, ...api, check, environment, json, remove };
}

describe('production preflight', { timeout: 30_000 }, () => {
  it('binds a successful main run to the exact attempt and checks approval again', async () => {
    const box = await fixture();
    const result = await box.check();
    expect(result.ok, result.output).toBe(true);
    expect(await box.read('output')).toContain('environment_id=8');
    expect(JSON.parse((await box.read('output')).split('manifest=')[1]!)).toEqual(proof());
    expect(await box.read('summary')).toContain('runs/71/attempts/2');
    const approved = (id = '8') => box.check({ ENVIRONMENT_ID: id }, ['approved']);
    expect((await approved()).ok).toBe(true);
    expect((await approved('9')).ok).toBe(false);
    await box.json('approvals', []);
    expect((await approved()).ok).toBe(false);
    await box.json('approvals', [
      { state: 'approved', environments: [box.environment], user: { id: 15 } },
    ]);
    expect((await approved()).ok).toBe(false);
  });

  it('rejects malformed or foreign commits and non-main dispatch before proof lookup', async () => {
    const box = await fixture();
    for (const RELEASE of [
      'a',
      release.toUpperCase(),
      release + '\n',
      ' ' + release,
      '$(touch bad)',
    ]) {
      expect((await box.check({ RELEASE })).ok).toBe(false);
    }
    for (const env of [
      { OPERATION: 'start' },
      { GITHUB_REPOSITORY: 'fork/wedding-planner' },
      { GITHUB_REF: 'refs/tags/main' },
      { GITHUB_EVENT_NAME: 'push' },
      { GITHUB_RUN_ATTEMPT: '2' },
    ])
      expect((await box.check(env)).ok).toBe(false);
    expect(await box.read('calls')).toBe('');
    await box.json('compare', { base_commit: { sha: release }, status: 'diverged' });
    expect((await box.check()).ok).toBe(false);
    expect(existsSync(box.path('bad'))).toBe(false);
  });

  it('requires an existing protected environment with only the main branch', async () => {
    const box = await fixture();
    for (const policies of [
      [],
      [{ type: 'tag', name: 'main' }],
      [{ type: 'branch', name: '*' }],
      [
        { type: 'branch', name: 'main' },
        { type: 'branch', name: 'dev' },
      ],
    ]) {
      await box.json('branches', { total_count: policies.length, branch_policies: policies });
      expect((await box.check()).ok).toBe(false);
    }
    await box.json('branches', {
      total_count: 1,
      branch_policies: [{ type: 'branch', name: 'main' }],
    });
    for (const fields of [
      { protection_rules: [] },
      { deployment_branch_policy: null },
      { protection_rules: [{ type: 'required_reviewers', reviewers: [] }] },
    ]) {
      await box.json('environment', { ...box.environment, ...fields });
      expect((await box.check()).ok).toBe(false);
    }
    await box.remove('environment');
    expect((await box.check()).ok).toBe(false);
    expect(await box.read('calls')).not.toContain('actions/');
  });

  it('excludes foreign runs, failed attempts, untested and expired or unrelated artifacts', async () => {
    const box = await fixture();
    for (const runs of [
      [],
      [{ ...box.run, event: 'pull_request' }],
      [{ ...box.run, head_repository: { id: 15 } }],
      [{ ...box.run, head_sha: second }],
    ]) {
      await box.json('runs', { workflow_runs: runs });
      expect((await box.check()).ok).toBe(false);
    }
    await box.json('runs', { workflow_runs: [box.run] });
    await box.json('attempt', box.attempt(2, { conclusion: 'failure' }));
    expect((await box.check()).ok).toBe(false);
    await box.json('attempt', box.attempt());
    // The jobs of an old stand deployment, a failed stack, a stack of another attempt.
    for (const jobs of [
      box.jobs(2, legacyJobs),
      box.jobs(2).map((job) => (job.name === 'stack' ? { ...job, conclusion: 'failure' } : job)),
      box.jobs(2).map((job) => (job.name === 'stack' ? { ...job, run_attempt: 1 } : job)),
    ]) {
      await box.json('jobs', { jobs });
      const result = await box.check();
      expect(result.ok).toBe(false);
      expect(result.output).toContain('passed the stack test');
    }
    await box.json('jobs', { jobs: box.jobs() });
    for (const fields of [
      { expired: true },
      { name: 'release-' + second + '-71-2' },
      { workflow_run: { id: 72 } },
    ]) {
      await box.json('artifacts', { artifacts: [{ ...box.artifact(), ...fields }] });
      expect((await box.check()).ok).toBe(false);
    }
    expect((await box.check({ OPERATION: 'rollback' })).ok).toBe(true);
    expect(await box.read('output')).not.toContain('manifest=');
  });

  it.each([
    ['compare', [], 'contents: read'],
    ['environment', [], 'actions: read'],
    ['branches', [], 'actions: read'],
    ['compare', ['approved'], 'contents: read'],
    ['runs', [], 'actions: read'],
    ['attempt', [], 'actions: read'],
    ['jobs', [], 'actions: read'],
    ['artifacts', [], 'actions: read'],
    ['proof.zip', [], 'actions: read'],
  ] as const)(
    'names the right the token lacks when reading %s fails',
    async (file, args, right) => {
      const box = await fixture();
      await box.remove(file);
      const result = await box.check({ ENVIRONMENT_ID: '8' }, [...args]);
      expect(result.ok).toBe(false);
      expect(result.output).toContain('The job token needs ' + right);
      expect(existsSync(box.path('output')) && (await box.read('output'))).not.toContain(
        'manifest=',
      );
    },
  );

  // The server receives the token of the approved job: the advice must not be to widen it.
  it.each(['environment', 'branches', 'approvals'] as const)(
    'after the approval, says the job reads %s without actions: read on purpose',
    async (file) => {
      const box = await fixture();
      await box.remove(file);
      const result = await box.check({ ENVIRONMENT_ID: '8' }, ['approved']);
      expect(result.ok).toBe(false);
      expect(result.output).toContain('without actions: read on purpose');
      expect(result.output).toContain('only while the repository is public');
      expect(result.output).not.toContain('needs actions: read');
    },
  );

  it('rejects an open schema, missing digest, wrong architecture, later attempt or repository', async () => {
    const box = await fixture();
    const { images } = proof();
    for (const fields of [
      { extra: true },
      { run_id: '72' },
      { run_attempt: '3' },
      { repository_id: '18' },
      { platform: 'linux/arm64' },
      { images: { ...images, web: undefined } },
      { images: { ...images, fifth: images.api } },
      { images: { ...images, migrate: 'latest' } },
    ]) {
      await box.zip({ ...proof(), ...fields });
      expect((await box.check()).ok).toBe(false);
    }
  });
});

const skopeo = `#!/bin/bash
set -eu
echo "$*" >>calls
case "$*" in
  *-api[:@]*) n=1 ;;
  *-web[:@]*) n=2 ;;
  *-worker[:@]*) n=3 ;;
  *-migrate[:@]*) n=4 ;;
  *) exit 45 ;;
esac
if [ "$1" = copy ]; then
  [[ "$*" == *" --all --preserve-digests "*@sha256:*"-production-"* ]] || exit 46
  touch "$n"
  exit
fi
if [[ "$*" == *-production-* ]]; then
  if [ "$n" = "$DENIED" ]; then echo unauthorized >&2; exit 1; fi
  if [ ! -e "$n" ]; then echo 'manifest unknown' >&2; exit 1; fi
  if [ "$n" = "$CHANGED" ]; then n=9; fi
elif [ "$n" = "$MISSING" ]; then exit 1
elif [ "$n" = "$MOVED" ]; then n=8; fi
printf '{"Digest":"sha256:%s","Os":"linux","Architecture":"%s"}' "$(printf '%064d' 0 | tr 0 "$n")" "$ARCH"
`;

it('records all built digests, copies by digest, rechecks tags and refuses conflicts or missing images', async () => {
  const box = await runner(dirs);
  await box.write('bin/skopeo', skopeo, 0o755);
  await box.write(
    'bin/docker',
    `#!/bin/bash
case "$*" in
  'image inspect --format '*) echo "sha256:$BUILT" ;;
  'buildx imagetools inspect --raw '*@sha256:*) echo '{"config":{"digest":"sha256:${'f'.repeat(64)}"}}' ;;
  *) exit 44 ;;
esac
`,
    0o755,
  );
  const run = (extra = {}, script = 'promote-images') =>
    box.exec(fromRoot('scripts/deploy/' + script + '.sh'), {
      ARCH: 'amd64',
      MISSING: '',
      MOVED: '',
      BUILT: 'f'.repeat(64),
      CHANGED: '',
      DENIED: '',
      GITHUB_RUN_ID: '71',
      GITHUB_RUN_ATTEMPT: '2',
      GITHUB_SHA: release,
      IMAGE_PREFIX: 'ghcr.io/klukvas/wedding-planner',
      ...extra,
    });
  expect((await run({}, 'record-images')).ok).toBe(true);
  expect(JSON.parse((await box.read('output')).slice('manifest='.length))).toEqual(proof());
  expect((await run({ BUILT: 'a'.repeat(64) }, 'record-images')).ok).toBe(false);
  expect((await run({ MOVED: '1' })).ok).toBe(false);
  expect((await run({ ARCH: 'arm64' })).ok).toBe(false);
  expect((await run({ DENIED: '1' })).ok).toBe(false);
  expect((await run({ MISSING: '4' })).ok).toBe(false);
  expect((await run()).ok).toBe(true);
  expect((await run()).ok).toBe(true);
  expect((await run({ CHANGED: '2' })).ok).toBe(false);
  const copies = (await box.read('calls')).split('\n').filter((line) => line.startsWith('copy'));
  expect(copies).toHaveLength(4);
  for (const service of services)
    expect(copies.join('\n')).toContain('-production-' + service + ':' + release);
}, 30_000);
