import { readFileSync } from 'node:fs';
import { fromRoot } from '@wp/config/paths';
import { describe, expect, it } from 'vitest';

function ceilings(stack: 'prod' | 'test') {
  const compose = readFileSync(fromRoot(`docker-compose.${stack}.yml`), 'utf8');
  const services = compose.split(/^services:\n/m)[1]!.split(/^volumes:/m)[0]!;
  const limits: Record<string, number> = {};
  for (const [, name, body] of services.matchAll(/^ {2}([\w-]+):\n((?: {4}.*\n)+)/gm)) {
    const limit = body!.match(/^ {4}mem_limit: (\d+)m$/m);
    if (limit) limits[name!] = Number(limit[1]);
    else if (stack === 'prod') throw new Error('Missing memory ceiling for ' + name);
  }
  return limits;
}

describe('container memory in MiB', () => {
  it('fits the permanent production services and system reserve on 4 GiB', () => {
    const { migrate, ...permanent } = ceilings('prod');
    expect(migrate).toBe(384);
    expect(permanent).toEqual({
      api: 1184,
      worker: 1440,
      web: 384,
      postgres: 256,
      redis: 64,
      caddy: 128,
    });
    expect(Object.values(permanent).reduce((sum, limit) => sum + limit, 640)).toBeLessThanOrEqual(
      4096,
    );
  });

  it('stops Redis well below its ceiling, refusing writes instead of evicting jobs', () => {
    const compose = readFileSync(fromRoot('docker-compose.prod.yml'), 'utf8');
    const redis = compose.split(/^ {2}redis:\n/m)[1]!.split(/^ {2}\w/m)[0]!;
    const command = [...redis.matchAll(/^ {6}- (.+)$/gm)].map((match) => match[1]!);
    const option = (name: string) => command[command.indexOf(`--${name}`) + 1];
    expect(command[0]).toBe('redis-server');
    expect([option('maxmemory'), option('maxmemory-policy')]).toEqual(['32mb', 'noeviction']);
    expect(ceilings('prod').redis).toBeGreaterThanOrEqual(2 * 32);
  });

  it('adds only the mailbox ceiling to the test stand', () => {
    expect(ceilings('test')).toEqual({ mailpit: 96 });
  });
});
