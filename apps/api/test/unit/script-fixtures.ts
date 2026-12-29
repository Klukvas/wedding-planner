import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fromRoot } from '@wp/config/paths';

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

/** The lifecycle the README asks for: copies expire after 28 days, old versions a day later. */
export const RULES = JSON.stringify({
  Rules: [
    {
      ID: 'backups',
      Status: 'Enabled',
      Filter: { Prefix: '' },
      Expiration: { Days: 28 },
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
    grep -qFx -f "$root/bearer" || exit 44
    cat "$root/bearer" >&2
    if [ "$TIMEOUT" ]; then exit 28; fi
    if [ "$REPLY" ]; then printf '%s' "$REPLY"; else printf '{"data":[]}\n200'; fi ;;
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
  const mail = 're_' + marker();
  const monitor = 'https://monitor.example/' + marker();
  const files = [marker(), marker() + '+/='];
  const backup = [marker(), marker()];
  await write('bearer', 'Authorization: Bearer ' + mail);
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
