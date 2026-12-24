// Builds the internal packages once, then watches them and runs API, worker and web together.
import { spawn, spawnSync } from 'node:child_process';

const build = spawnSync('pnpm', ['build:packages'], { stdio: 'inherit' });
if (build.status !== 0) process.exit(build.status ?? 1);

const tasks = [
  ['--filter', './config', '--filter', './packages/*', '--parallel', 'run', 'dev'],
  ['--filter', '@wp/api', 'run', 'dev'],
  ['--filter', '@wp/web', 'run', 'dev'],
];

// Each task gets its own process group, so stopping it also stops its watchers.
const children = tasks.map((args) => spawn('pnpm', args, { stdio: 'inherit', detached: true }));
let stopping = false;

function stop(code) {
  if (stopping) return;
  stopping = true;
  for (const child of children) {
    try {
      process.kill(-child.pid, 'SIGTERM');
    } catch {
      // Already gone.
    }
  }
  process.exitCode = code;
}

for (const child of children) child.on('exit', (code) => stop(code ?? 0));
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => stop(0));
