import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fromRoot } from '@wp/config/paths';
import { MAX_JOURNAL_BYTES } from '../../src/modules/backup/format.js';

// The parent owns the terminal. Answers travel over a pipe, never in the test runner's argv.
const PTY = String.raw`
import errno, json, os, pty, select, signal, sys, termios
answers = iter(json.load(sys.stdin))
pid, fd = pty.fork()
if pid == 0:
    flags = [] if sys.argv[1].endswith("test-stand.sh") else ["-x"]
    os.execvp("bash", ["bash", *flags, *sys.argv[1:]])
pending = b""
while True:
    if not select.select([fd], [], [], 6)[0]:
        os.killpg(pid, signal.SIGKILL)
        sys.exit("stalled prompt")
    try:
        chunk = os.read(fd, 8192)
    except OSError as e:
        if e.errno == errno.EIO: break
        raise
    if not chunk: break
    sys.stdout.buffer.write(chunk)
    sys.stdout.buffer.flush()
    pending += chunk
    if pending.endswith(b": "):
        answer = next(answers, None)
        if answer is None:
            os.write(fd, b"\x04")
        else:
            if not termios.tcgetattr(fd)[3] & termios.ECHO:
                print("[hidden]", flush=True)
            os.write(fd, answer.encode() + b"\n")
        pending = b""
sys.exit(0 if os.waitpid(pid, 0)[1] == 0 else 1)
`;

/** The lifecycle the README asks for: copies expire after 27 days, old versions a day later. */
export const RULES = JSON.stringify({
  Rules: [
    {
      ID: 'backups',
      Status: 'Enabled',
      Filter: { Prefix: '' },
      Expiration: { Days: 27 },
      NoncurrentVersionExpiration: { NoncurrentDays: 1 },
    },
    {
      ID: 'markers',
      Status: 'Enabled',
      Filter: {},
      Expiration: { ExpiredObjectDeleteMarker: true },
    },
  ],
});

const FAKE = String.raw`#!/bin/bash
set -e
RULES='${RULES}'
root=$(dirname "$(dirname "$0")")
tool=$(basename "$0")
source "$root/controls"
echo "$tool $*" >>"$root/calls"
cat /proc/$$/cmdline /proc/$PPID/cmdline >>"$root/argv"
ps -ww -o args= -p "$$,$PPID" >>"$root/argv"
case $tool in
  id) echo 0 ;;
  chown) [ "$1" = 1000 ] ;;
  getent) exit 1 ;;
  docker)
    if [ "$DOCKER_HOST" = inherited ]; then exit 48; fi
    case "$*" in
      'compose version'|'compose --env-file '*' config --quiet') ;;
      'volume ls --format {{.Name}}')
        [ "$VOLUMES" != error ] || exit 1
        echo "$VOLUMES" ;;
      'ps '*) if [ "$BUSY" ]; then echo other; fi ;;
      *amazon/aws-cli:2.31.11*)
        case "$*" in
          *files-bucket*) pair=files ;;
          *backup-bucket*) pair=backup ;;
          *) exit 40 ;;
        esac
        printf '%s:%s' "$AWS_ACCESS_KEY_ID" "$AWS_SECRET_ACCESS_KEY" | cmp -s - "$root/$pair"
        echo "$AWS_ACCESS_KEY_ID $AWS_SECRET_ACCESS_KEY" >&2
        if [ "$DENIED" = "$pair" ]; then echo "403 AccessDenied" >&2; exit 1; fi
        if [ "$S3_FAIL" ] && [[ "$*" == *"$S3_FAIL"* ]]; then exit 124; fi
        # Like the real client: the message names the bucket, the code does not.
        refuse() {
          echo "An error occurred ($1) when calling the operation: refused for $pair-bucket" >&2
          exit 254
        }
        case "$*" in
          *list-objects-v2*) if [ "$OLD" ]; then echo db-old.dump.enc; fi ;;
          *get-bucket-versioning*) if [ "$VERSIONING" != off ]; then echo '{"Status":"Enabled"}'; fi ;;
          *get-object-lock-configuration*)
            if [ "$LOCK" = none ]; then refuse ObjectLockConfigurationNotFoundError; fi
            # MODE:DAYS, compliance for 27 days unless the test says otherwise.
            IFS=: read -r mode days <<<"$LOCK"
            printf '{"ObjectLockConfiguration":{"ObjectLockEnabled":"Enabled","Rule":{"DefaultRetention":{"Mode":"%s","Days":%s}}}}' \
              "$(printf '%s' "$mode" | grep . || echo COMPLIANCE)" "$(printf '%s' "$days" | grep . || echo 27)" ;;
          *get-bucket-lifecycle-configuration*)
            if [ "$LIFECYCLE" = none ]; then refuse NoSuchLifecycleConfiguration; fi
            if [ "$LIFECYCLE" ]; then echo "$LIFECYCLE"; else echo "$RULES"; fi ;;
          *head-object*) echo v1 ;;
          *'get-object '*'--version-id v1 '*) cat "$root/object"; wc -c <"$root/object" ;;
          *delete-object*)
            case $DESTROY in
              '') refuse AccessDenied ;;
              any) ;;
              bypass) [[ "$*" == *--bypass-governance-retention* ]] || refuse AccessDenied ;;
              *) refuse "$DESTROY" ;;
            esac ;;
          *'s3 cp --only-show-errors - '*) cat >"$root/object" ;;
          *'s3 cp '*)
            if [ "$CORRUPT" ]; then echo bad; else cat "$root/object"; fi ;;
          *'s3 rm '*) rm -f "$root/object" ;;
          *) exit 41 ;;
        esac ;;
      *) exit 42 ;;
    esac ;;
  curl)
    [[ "$*" == *"--config -"* && "$*" == *"--request POST"* && "$*" == *"--output /dev/null"* ]] || exit 43
    IFS= read -r header
    echo "$header" | cmp -s - "$root/api-header" || exit 44
    sed 's/^data = //' | jq -er 'fromjson | select(.headers["X-Sib-Sandbox"] == "drop")' >"$root/probe"
    cat "$root/api-header" >&2
    if [ "$TIMEOUT" ]; then exit 28; fi
    if [ "$REPLY" ]; then printf '%s' "$REPLY"; else printf '201'; fi ;;
  systemctl) if [ "$1" = show ]; then echo tomorrow; fi ;;
  fallocate) touch "$3" ;;
  blkid) echo swap ;;
  mkswap) ;;
  swapon) echo "$1 file" >"$root/proc/swaps" ;;
  install|mv)
    if [ "$STOP" = "$tool" ] && [[ "$*" == *"$AT"* ]]; then
      kill -"$SIGNAL" "$PPID"
      exit 1
    fi
    exec "/usr/bin/$tool" "$@" ;;
esac
`;

/** Redirects even absolute system paths into a disposable copy. No test hooks in the installer. */
export const redirect = (source: string, root: string) =>
  source.replace(/\/(etc\/|run\/systemd|proc\/|swapfile)/g, root + '/$1');

export async function server(dirs: string[]) {
  const root = await mkdtemp(join(tmpdir(), 'wp-production-'));
  dirs.push(root);
  const path = (name: string) => join(root, name);
  const read = (name: string) => readFile(path(name), 'utf8');
  const write = (name: string, value: string, mode = 0o600) =>
    writeFile(path(name), value, { mode });
  for (const dir of ['bin', 'scripts/deploy', 'etc/systemd/system', 'run/systemd/system', 'proc']) {
    await mkdir(path(dir), { recursive: true });
  }
  for (const file of ['controls', 'calls', 'argv', 'etc/fstab', 'proc/swaps'])
    await write(file, '');
  await write('proc/meminfo', 'MemTotal: 8000000 kB\n');
  for (const tool of [
    'docker',
    'curl',
    'id',
    'chown',
    'getent',
    'systemctl',
    'fallocate',
    'blkid',
    'mkswap',
    'swapon',
    'install',
    'mv',
  ]) {
    await write('bin/' + tool, FAKE, 0o755);
  }
  for (const script of [
    'lib',
    'setup-lib',
    'production-env',
    'production-check',
    'production-setup',
    'test-stand',
  ]) {
    const file = 'scripts/deploy/' + script + '.sh';
    const source = await readFile(fromRoot(file), 'utf8');
    await write(file, redirect(source, root), 0o755);
  }
  await write('scripts/deploy/deploy.sh', '#!/bin/bash\necho "deploy $*"\n', 0o755);
  const marker = () => randomBytes(22).toString('hex');
  const mail = 'brevo-' + marker();
  const monitor = 'https://monitor.example/' + marker();
  const files = [marker(), marker() + '+/='];
  const backup = [marker(), marker()];
  await write('api-header', 'header = "api-key: ' + mail + '"\n');
  await write('files', files.join(':'));
  await write('backup', backup.join(':'));
  const answers = [
    'site.example',
    'from@site.example',
    'help@site.example',
    mail,
    '',
    'https://files.example',
    'eu',
    'files-bucket',
    ...files,
    'https://backup.example',
    'eu',
    'backup-bucket',
    ...backup,
    monitor,
  ];
  // Production drops caller variables. Pass fault injection directly to the fake tools.
  const controls = (env: NodeJS.ProcessEnv) =>
    write(
      'controls',
      Object.entries(env)
        .filter(([name]) =>
          /^(BUSY|VOLUMES|STOP|SIGNAL|AT|DENIED|S3_FAIL|OLD|CORRUPT|TIMEOUT|REPLY|FAIL_UP|FAIL_SMOKE|NOT_SYNCED|WRONG|HELD|BAD_TAG|MISSING|VERSIONING|LOCK|LIFECYCLE|DESTROY|LISTED|BLOCK_UP|REFUSE|NO_START|NO_DOCKER|NO_CONFIG|GONE|CADDY_DOWN)$/.test(
            name,
          ),
        )
        .map(([name, value]) => `${name}='${value}'`)
        .join('\n'),
    );
  const run = async (
    input: string[] = [],
    env: Record<string, string> = {},
    args: string[] = ['production-setup.sh'],
  ) => {
    await controls(env);
    return new Promise<{ ok: boolean; output: string }>((resolve, reject) => {
      const proc = spawn('python3', ['-c', PTY, 'scripts/deploy/' + args[0], ...args.slice(1)], {
        cwd: root,
        env: { PATH: path('bin') + ':' + process.env.PATH, ...env },
      });
      let output = '';
      proc.stdout.on('data', (data) => {
        output += data;
      });
      proc.stderr.on('data', (data) => {
        output += data;
      });
      proc.on('error', reject);
      proc.on('close', (code) => resolve({ ok: code === 0, output: output.replaceAll('\r', '') }));
      proc.stdin.end(JSON.stringify(input));
    });
  };
  const check = (env = {}) => run([], env, ['production-setup.sh', '--check']);
  const validate = () => run([], {}, ['production-check.sh']);
  return {
    root,
    controls,
    path,
    read,
    write,
    answers,
    run,
    check,
    validate,
    markers: [mail, monitor.split('/').pop()!, ...files, ...backup],
  };
}

export const repository = 'Klukvas/wedding-planner';
export const release = 'a'.repeat(40);
export const services = ['api', 'web', 'worker', 'migrate'];
export function proof(sha = release) {
  return {
    version: 1,
    repository,
    repository_id: '13',
    sha,
    run_id: '71',
    run_attempt: '2',
    platform: 'linux/amd64',
    images: Object.fromEntries(
      services.map((name, i) => [name, 'sha256:' + String(i + 1).repeat(64)]),
    ),
  };
}

export async function runner(dirs: string[]) {
  const box = await server(dirs);
  const env = {
    PATH: box.path('bin') + ':' + process.env.PATH,
    HOME: box.root,
    BOX: box.root,
    GITHUB_REPOSITORY: repository,
    GITHUB_REPOSITORY_ID: '13',
    GITHUB_EVENT_NAME: 'workflow_dispatch',
    GITHUB_REF: 'refs/heads/main',
    GITHUB_RUN_ID: '83',
    GITHUB_RUN_ATTEMPT: '1',
    GITHUB_OUTPUT: box.path('output'),
    GITHUB_STEP_SUMMARY: box.path('summary'),
    OPERATION: 'deploy',
    RELEASE: release,
    MANIFEST: JSON.stringify(proof()),
  };
  const exec = (
    script: string,
    extra: NodeJS.ProcessEnv = {},
    args: string[] = [],
    disconnected = false,
  ) =>
    new Promise<{ ok: boolean; output: string }>((resolve, reject) => {
      const command = disconnected
        ? ['-c', 'exec bash "$@" 2> >(exit 0)', 'bash', script, ...args]
        : [script, ...args];
      const proc = spawn('bash', command, {
        cwd: box.root,
        env: { ...env, ...extra },
        timeout: 15_000,
      });
      let output = '';
      proc.stdout.on('data', (data) => {
        output += data;
      });
      proc.stderr.on('data', (data) => {
        output += data;
      });
      proc.on('error', reject);
      proc.on('close', (code) => resolve({ ok: code === 0, output }));
      proc.stdin.end();
    });
  return { ...box, env, exec };
}

/**
 * The GitHub API as the job token sees it. A request reads api/<path with - for />, plus -push
 * when it asks for push runs only. With --paginate --slurp it returns that page and any
 * <file>.2, <file>.3 … as one list; a missing file is a failed read.
 */
const GH = `#!/bin/bash
echo "$*" >>"$BOX/calls"
[ "$1" = api ] || exit 43
path=\${2#repos/$GITHUB_REPOSITORY/}
query=
case $path in *'?'*) query=\${path#*'?'} path=\${path%%'?'*} ;; esac
key=$BOX/api/$(printf '%s' "$path" | tr / -)
case "&$query&" in *'&event=push&'*) key=$key-push ;; esac
[ -f "$key" ] || exit 44
if [[ " $* " == *' --slurp '* ]]; then
  [[ " $* " == *' --paginate '* ]] || exit 45
  printf '['
  cat "$key"
  page=2
  while [ -f "$key.$page" ]; do
    printf ','
    cat "$key.$page"
    page=$((page + 1))
  done
  printf ']'
else
  cat "$key"
fi
`;

export const second = 'b'.repeat(40);
export const third = 'c'.repeat(40);

export const checks = ['check (code)', 'check (api)', 'check (e2e)'];
/** The jobs that a push run of today's deploy.yml runs; select and deploy are listed as skipped. */
export const pushJobs = [...checks, 'images', 'stack'];
/** A push run of the old deploy.yml that put the release on the stand. */
export const legacyJobs = [
  ...checks,
  'images',
  'deploy',
  ...['web', 'api', 'worker', 'migrate'].map((image) => `remove old images (${image})`),
];

/**
 * One push run (71) whose attempt 2 built `release` and passed the stack test, listed with and
 * without the push filter, with its jobs over all attempts. GitHub lists a job whose `if:` was
 * false as completed and skipped: `jobs()` does too, `jobs(n, names)` lists only those names.
 */
export async function github(box: Awaited<ReturnType<typeof runner>>, sha = release) {
  await mkdir(box.path('api'));
  await box.write('bin/gh', GH, 0o755);
  const json = (key: string, value: unknown) => box.write('api/' + key, JSON.stringify(value));
  const zip = async (value: unknown, id = 33) => {
    await box.write('release.json', JSON.stringify(value));
    await rm(box.path('proof.zip'), { force: true });
    execFileSync('zip', ['-q', 'proof.zip', 'release.json'], { cwd: box.root });
    await rename(box.path('proof.zip'), box.path(`api/actions-artifacts-${id}-zip`));
    await rm(box.path('release.json'));
  };
  const success = { status: 'completed', conclusion: 'success' };
  const run = {
    id: 71,
    run_attempt: 2,
    path: '.github/workflows/deploy.yml',
    repository: { id: 13 },
    head_repository: { id: 13 },
    head_branch: 'main',
    head_sha: sha,
    event: 'push',
    ...success,
  };
  const artifact = (attempt = 2, id = 33) => ({
    id,
    name: `release-${sha}-71-${attempt}`,
    expired: false,
    workflow_run: { id: 71 },
  });
  const attempt = (n = 2, fields = {}) => ({ ...run, run_attempt: n, ...fields });
  const jobs = (n = 2, names = pushJobs) => [
    ...names.map((name) => ({ ...success, name, run_id: 71, run_attempt: n })),
    ...(names === pushJobs ? ['select', 'deploy'] : []).map((name) => ({
      ...success,
      conclusion: 'skipped',
      name,
      run_id: 71,
      run_attempt: n,
    })),
  ];
  await json('compare-' + sha + '...main', { base_commit: { sha }, status: 'ahead' });
  await json('actions-workflows-deploy.yml-runs-push', { workflow_runs: [run] });
  await json('actions-workflows-deploy.yml-runs', { workflow_runs: [run] });
  await json('actions-runs-71-jobs', { jobs: jobs() });
  await json('actions-runs-71-artifacts', { artifacts: [artifact()] });
  await json('actions-runs-71-attempts-2', attempt());
  await json('actions-runs-71-attempts-2-jobs', { jobs: jobs() });
  await zip(proof(sha));
  return { json, zip, run, artifact, attempt, jobs };
}

type Node = string | { [key: string]: Node };

/**
 * Reads the block mappings of a workflow; lists and block scalars stay unread. No YAML parser is
 * installed, and the permissions of a job need nothing more.
 */
export function mappings(text: string): Node {
  const lines = text
    .split('\n')
    .map((line) => line.replace(/\s+#.*$/, '').replace(/^\s*#.*$/, ''))
    .filter((line) => line.trim() !== '')
    .map((line) => ({ indent: line.length - line.trimStart().length, text: line.trim() }));
  let at = 0;
  const scalar = (value: string): Node => {
    const flow = value.match(/^\{(.*)\}$/);
    if (!flow) return value.replace(/^(['"])(.*)\1$/, '$2');
    const entries = flow[1]!.split(',').filter((entry) => entry.trim() !== '');
    return Object.fromEntries(entries.map((entry) => entry.split(':').map((part) => part.trim())));
  };
  const block = (indent: number): Node => {
    const map: { [key: string]: Node } = {};
    while (at < lines.length && lines[at]!.indent >= indent) {
      const line = lines[at++]!;
      const pair = line.text.match(/^([\w-]+):(?:\s+(.*))?$/);
      if (line.indent > indent || !pair) continue;
      const next = lines[at];
      const nested = !pair[2] && next && next.indent > indent && !next.text.startsWith('-');
      map[pair[1]!] = nested ? block(next.indent) : scalar(pair[2] ?? '');
    }
    return map;
  };
  return block(0);
}

/** The release tests only need a worker that consumes stdin and returns nonempty lists. */
export const fileWorker = `
  'run --rm --pull never --user 0 --network none '*'/backup/files'*) ;;
  *'files.cli.js capabilities --restore --probe --replay --snapshot') echo 1 ${MAX_JOURNAL_BYTES} probe replay snapshot ;;
  *'files.cli.js copy '*) cat >/dev/null; echo unfinished ;;
  *'files.cli.js finish '*) cat >/dev/null; echo manifest ;;
  *'files.cli.js check --journals '*)
    # The final frame is the selected journal in the lock-order test.
    python3 -c 'import sys
stream = sys.stdin.buffer
while size := stream.readline(): selected = stream.read(int(size))
sys.stdout.buffer.write(selected)' >"$BOX/checked"
    exit 1 ;;
  *'files.cli.js '*) cat >/dev/null ;;
`;
