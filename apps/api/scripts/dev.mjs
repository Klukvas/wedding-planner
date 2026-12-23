// Compiles on change and restarts the HTTP server and the worker.
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const cwd = fileURLToPath(new URL('..', import.meta.url));
const tsc = createRequire(import.meta.url).resolve('typescript/bin/tsc');
const compile = ['-p', 'tsconfig.build.json'];

const first = spawnSync(process.execPath, [tsc, ...compile], { cwd, stdio: 'inherit' });
if (first.status !== 0) process.exit(first.status ?? 1);

const children = [
  [tsc, ...compile, '--watch', '--preserveWatchOutput'],
  ['--watch', 'dist/main.js'],
  ['--watch', 'dist/worker.js'],
].map((args) => spawn(process.execPath, args, { cwd, stdio: 'inherit' }));

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => children.forEach((child) => child.kill(signal)));
}
