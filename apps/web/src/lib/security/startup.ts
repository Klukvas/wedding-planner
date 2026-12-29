import { getFeatures } from '@wp/config/features';
import { DEV_INTERNAL_API_SECRET } from '@wp/config/runtime';
import { metrilarkKeyProblem } from '../metrilark/config';

type Env = Record<string, string | undefined>;

/** Reasons the web server must not start with this environment. */
export function startupProblems(env: Env = process.env): string[] {
  const problems: string[] = [];
  try {
    getFeatures(env);
  } catch (error) {
    problems.push((error as Error).message);
  }
  // A mistyped key would silently count nothing; the message names the setting, not its value.
  const counterKey = metrilarkKeyProblem(env);
  if (counterKey) problems.push(counterKey);
  if (env.NODE_ENV !== 'production') return problems;

  const secret = env.INTERNAL_API_SECRET ?? '';
  if (secret.length < 32 || secret === DEV_INTERNAL_API_SECRET) {
    problems.push('INTERNAL_API_SECRET must be a private value of at least 32 characters');
  }
  // Its default is localhost, which would end up in links and fail every origin check.
  if (!env.WEB_ORIGIN) problems.push('WEB_ORIGIN is required in production');
  return problems;
}

export function enforceStartup(): void {
  const problems = startupProblems();
  if (problems.length === 0) return;
  console.error(`Invalid configuration:\n- ${problems.join('\n- ')}`);
  process.exit(1);
}
