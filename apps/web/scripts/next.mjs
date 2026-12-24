// `next dev` or the standalone production server, on the port of this checkout's slot.
import { spawn } from 'node:child_process';
import { cpSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadRootEnv } from '@wp/config/paths';
import { webPort } from '@wp/config/runtime';

loadRootEnv();

const mode = process.argv[2];
const app = fileURLToPath(new URL('..', import.meta.url));
const port = String(webPort());
let args;

if (mode === 'dev') {
  args = [createRequire(import.meta.url).resolve('next/dist/bin/next'), 'dev', '--port', port];
} else if (mode === 'start') {
  const standalone = join(app, '.next/standalone/apps/web');
  if (!existsSync(join(standalone, 'server.js'))) {
    throw new Error('No production build. Run `pnpm build` first.');
  }
  // The standalone output leaves static files for the deployment to place next to the server.
  cpSync(join(app, '.next/static'), join(standalone, '.next/static'), { recursive: true });
  if (existsSync(join(app, 'public'))) {
    cpSync(join(app, 'public'), join(standalone, 'public'), { recursive: true });
  }
  args = [join(standalone, 'server.js')];
} else {
  throw new Error('Usage: next.mjs dev|start');
}

const child = spawn(process.execPath, args, {
  cwd: app,
  stdio: 'inherit',
  env: { ...process.env, PORT: port, HOSTNAME: process.env.WEB_HOST || '0.0.0.0' },
});
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal));
child.on('exit', (code) => process.exit(code ?? 0));
