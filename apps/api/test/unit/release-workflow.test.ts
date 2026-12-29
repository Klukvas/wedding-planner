import { readFile } from 'node:fs/promises';
import { fromRoot } from '@wp/config/paths';
import { describe, expect, it } from 'vitest';
import { mappings } from './script-fixtures.js';

type Job = Record<string, unknown>;
const read = (name: string) => readFile(fromRoot('.github/workflows/' + name), 'utf8');
const jobsOf = (text: string) =>
  (mappings(text) as Record<string, Record<string, Job>>).jobs as Record<string, Job>;

/** The raw text of one job: from its key to the next job at the same indent. */
function block(text: string, name: string) {
  const start = text.indexOf('\n  ' + name + ':\n');
  expect(start, name).toBeGreaterThan(0);
  const rest = text.slice(start + 1);
  const next = rest.slice(1).search(/\n {2}[\w-]+:\n/);
  return next < 0 ? rest : rest.slice(0, next + 1);
}
/** The steps of a job, one string each, in order. */
const steps = (job: string) => job.split(/\n {6}- /).slice(1);

/** The bodies of all run: keys, single line or block. */
function runBodies(text: string) {
  const lines = text.split('\n');
  const bodies: string[] = [];
  lines.forEach((line, at) => {
    const run = line.match(/^(\s*)(?:- )?run:\s*(.*)$/);
    if (!run) return;
    if (!/^[|>]/.test(run[2]!)) return void bodies.push(run[2]!);
    const indent = run[1]!.length;
    const body: string[] = [];
    for (const next of lines.slice(at + 1)) {
      if (next.trim() !== '' && next.length - next.trimStart().length <= indent) break;
      body.push(next);
    }
    bodies.push(body.join('\n'));
  });
  return bodies;
}

/**
 * The run: bodies that put a value from outside the workflow file into shell code: inputs, needs,
 * steps, github, vars, secrets, env and anything else but a plain matrix key, which is a literal
 * of the same file.
 */
const leaks = (text: string) =>
  runBodies(text).filter((body) =>
    body.replace(/\$\{\{\s*matrix\.[\w-]+\s*\}\}/g, '').includes('${{'),
  );

describe('Check and deploy', () => {
  it('builds and tests on push without the server, its secrets or its environment', async () => {
    const text = await read('deploy.yml');
    for (const name of ['check', 'images', 'stack']) {
      const job = block(text, name);
      expect(job, name).not.toMatch(/environment|secrets\.|remote\.sh|ssh|SERVER/i);
    }
    expect(text).not.toContain('delete-package-versions');
    expect(text).not.toMatch(/\n {2}clean:/);
    const jobs = jobsOf(text);
    expect(Object.keys(jobs)).toEqual(['check', 'images', 'stack', 'select', 'deploy']);
    expect(jobs.check!.if).toBe("github.event_name != 'workflow_dispatch'");
    expect(jobs.images!.if).toBe("github.event_name == 'push' && github.ref == 'refs/heads/main'");
    expect(jobs.stack!.if).toBe("needs.images.outputs.built == 'true'");
    expect(jobs.select!.if).toBe("github.event_name == 'workflow_dispatch'");
    expect(jobs.deploy!.if).toBe(
      "github.event_name == 'workflow_dispatch' && github.ref == 'refs/heads/main'",
    );
    expect(jobs.deploy!.needs).toBe('select');
    expect(jobs.deploy!.environment).toEqual({
      name: 'test',
      url: 'https://${{ vars.SITE_ADDRESS }}',
    });
  });

  it('gives each job exactly its rights', async () => {
    const text = await read('deploy.yml');
    expect((mappings(text) as Record<string, unknown>).permissions).toEqual({ contents: 'read' });
    const jobs = jobsOf(text);
    expect(jobs.check!.permissions).toBeUndefined();
    expect(jobs.images!.permissions).toEqual({
      contents: 'read',
      actions: 'read',
      packages: 'write',
    });
    for (const name of ['stack', 'deploy'])
      expect(jobs[name]!.permissions, name).toEqual({ contents: 'read', packages: 'read' });
    expect(jobs.select!.permissions).toEqual({ contents: 'read', actions: 'read' });
  });

  it('skips every step that writes images of a commit that already has a proof', async () => {
    const all = steps(block(await read('deploy.yml'), 'images'));
    const wanted = all.findIndex((step) => step.includes('scripts/deploy/needs-build.sh'));
    expect(wanted).toBe(1);
    expect(all[wanted]).toMatch(/^id: wanted\n/);
    const writes = all.filter((step) =>
      /login-action|compose .* (build|push)|record-images/.test(step),
    );
    expect(writes).toHaveLength(4);
    for (const step of writes) {
      expect(all.indexOf(step)).toBeGreaterThan(wanted);
      expect(step).toContain("if: steps.wanted.outputs.build == 'true'\n");
    }
  });

  it('uploads the proof once, as the last step of the stack job, only on success', async () => {
    const text = await read('deploy.yml');
    expect(text.match(/actions\/upload-artifact@/g)).toHaveLength(1);
    const stack = block(text, 'stack');
    const last = steps(stack).at(-1)!;
    expect(last).toMatch(/^uses: actions\/upload-artifact@[0-9a-f]{40} /);
    expect(last).toContain(
      'name: release-${{ github.sha }}-${{ github.run_id }}-${{ github.run_attempt }}',
    );
    expect(last).toContain('path: release.json');
    expect(last).not.toMatch(/\bif:/);
    // The scripts find the proof by the job name.
    expect(jobsOf(text).stack!.name).toBeUndefined();
    expect(stack).toContain('run: scripts/smoke/stack.sh');
  });

  it('serializes manual runs with the old ones and names them after the release', async () => {
    const text = await read('deploy.yml');
    expect(text).toContain(
      "group: ${{ github.workflow }}-${{ github.event_name == 'push' && github.sha || github.ref }}",
    );
    expect(text).toContain("cancel-in-progress: ${{ github.event_name == 'pull_request' }}");
    expect(text).toMatch(/^run-name: .*format\('Deploy \{0\}', inputs\.release\)/m);
    expect(text).toMatch(/^run-name: .*format\('Roll back to \{0\}', inputs\.rollback_to\)/m);
  });
});

describe('both workflows', () => {
  it.each(['deploy.yml', 'production.yml'])(
    'keep failures failing and expressions out of shell code (%s)',
    async (name) => {
      const text = await read(name);
      expect(text).not.toContain('continue-on-error');
      expect(text).not.toContain('always()');
      expect(leaks(text)).toEqual([]);
      // The matrix stays a literal: no expression feeds it.
      for (const [job, value] of Object.entries(jobsOf(text)))
        expect(JSON.stringify(value.strategy ?? {}), job).not.toContain('${{');
    },
  );

  it('notices a value from outside the file in a one-line and in a block run:', async () => {
    const text = await read('deploy.yml');
    const step = '      - run: corepack enable\n';
    expect(text).toContain(step);
    expect(
      leaks(text.replace(step, '      - run: corepack enable ${{ inputs.release }}\n')),
    ).toEqual(['corepack enable ${{ inputs.release }}']);
    const multiline =
      '      - run: |\n          corepack enable\n          echo ${{ inputs.release }}\n';
    expect(leaks(text.replace(step, multiline))).toHaveLength(1);
    for (const value of [
      'needs.select.outputs.release',
      'steps.wanted.outputs.build',
      'github.head_ref',
      'vars.SITE_ADDRESS',
      'secrets.SSH_KEY',
      'env.RELEASE',
    ])
      expect(leaks(text.replace(step, `      - run: echo \${{ ${value} }}\n`)), value).toHaveLength(
        1,
      );
    // The matrix keys of the check job are allowed.
    expect(leaks('      - run: docker compose up ${{ matrix.services }}\n')).toEqual([]);
  });

  it.each(['deploy.yml', 'production.yml'])(
    'check out the history in the jobs that send a release (%s)',
    async (name) => {
      const text = await read(name);
      const senders = Object.keys(jobsOf(text)).filter((job) =>
        block(text, job).includes('scripts/deploy/remote.sh'),
      );
      expect(senders.length).toBe(1);
      for (const job of senders)
        expect(block(text, job)).toContain('with: { persist-credentials: false, fetch-depth: 0 }');
    },
  );
});

describe('production workflow', () => {
  const job = (text: string) => jobsOf(text).production as Record<string, unknown>;
  const readOnly = { contents: 'read', packages: 'read' };

  it('gives the job whose token reaches the server only contents and packages read', async () => {
    const text = await read('production.yml');
    expect(job(text).environment).toBe('production');
    expect(job(text).permissions).toEqual(readOnly);
    // The reader notices a right added back and a shorthand in place of the list.
    const widened = text.replace(/( +)packages: read\n/, '$1packages: read\n$1actions: read\n');
    expect(job(widened).permissions).not.toEqual(readOnly);
    expect(job('jobs:\n  production:\n    permissions: write-all\n').permissions).toBe('write-all');
  });

  it('gives the other jobs exactly their rights', async () => {
    const text = await read('production.yml');
    expect((mappings(text) as Record<string, unknown>).permissions).toEqual({});
    const jobs = jobsOf(text);
    expect(jobs.preflight!.permissions).toEqual({ contents: 'read', actions: 'read' });
    expect(jobs.promote!.permissions).toEqual({ contents: 'read', packages: 'write' });
  });
});
