import { existsSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

let cached: string | undefined;

export function repoRoot(): string {
  if (cached) return cached;
  let dir = dirname(fileURLToPath(import.meta.url));
  while (!existsSync(join(dir, 'pnpm-workspace.yaml'))) {
    const parent = dirname(dir);
    if (parent === dir) throw new Error('Repository root not found');
    dir = parent;
  }
  cached = dir;
  return dir;
}

/** Resolves a configured path: relative values are relative to the repository root. */
export function fromRoot(path: string): string {
  return isAbsolute(path) ? path : resolve(repoRoot(), path);
}

/** Loads the optional root .env without overriding variables that are already set. */
export function loadRootEnv(): void {
  if (process.env.WP_SKIP_DOTENV === '1') return;
  const file = join(repoRoot(), '.env');
  if (existsSync(file)) process.loadEnvFile(file);
}
