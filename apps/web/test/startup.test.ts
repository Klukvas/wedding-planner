import { SERVER_RENDER_HEADER } from '@wp/core/http';
import { describe, expect, it, vi } from 'vitest';
import { internalHeaders } from '../src/lib/security/forwarding.js';
import { startupProblems } from '../src/lib/security/startup.js';

vi.mock('server-only', () => ({}));
vi.mock('next/headers', () => ({
  headers: async () => new Headers(),
  cookies: async () => ({ toString: () => 'wp_session=abc' }),
}));

const production = {
  NODE_ENV: 'production',
  INTERNAL_API_SECRET: 's'.repeat(32),
  WEB_ORIGIN: 'https://wedding.example',
};

describe('web startup', () => {
  it('needs the internal secret and the public origin in production', () => {
    expect(startupProblems(production)).toEqual([]);
    expect(startupProblems({ NODE_ENV: 'development' })).toEqual([]);
    for (const env of [
      { INTERNAL_API_SECRET: '' },
      { INTERNAL_API_SECRET: 'short' },
      { INTERNAL_API_SECRET: 'dev-only-internal-api-secret-not-for-production' },
      { WEB_ORIGIN: '' },
      { FEATURE_BUDGET: 'yes' },
    ]) {
      expect(startupProblems({ ...production, ...env }), JSON.stringify(env)).toHaveLength(1);
    }
  });

  it('stops on a malformed counter key and never prints it', () => {
    const key = 'mlk_prod_pk_0123456789abcdefghjkmnpqrstvwxyz0';
    expect(startupProblems({ ...production, METRILARK_PROJECT_KEY: key })).toEqual([]);
    expect(startupProblems({ ...production, METRILARK_PROJECT_KEY: '' })).toEqual([]);
    for (const env of [production, { NODE_ENV: 'development' }]) {
      const problems = startupProblems({ ...env, METRILARK_PROJECT_KEY: `${key}-typo` });
      expect(problems).toHaveLength(1);
      expect(problems[0]).toContain('METRILARK_PROJECT_KEY');
      expect(problems[0]).not.toContain(key);
    }
  });

  it('never signs forwarded addresses with the development secret in production', () => {
    expect(() => internalHeaders('1.2.3.4', { NODE_ENV: 'production' })).toThrow(
      'INTERNAL_API_SECRET',
    );
  });
});

describe('server-rendered API calls', () => {
  it('say that they cannot renew the session cookie', async () => {
    const fetcher = vi.fn(async () => new Response('{}'));
    vi.stubGlobal('fetch', fetcher);
    const { apiRequest } = await import('../src/lib/server/api.js');
    await apiRequest('/auth/me');
    const [, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    expect(new Headers(init.headers).get(SERVER_RENDER_HEADER)).toBe('1');
    vi.unstubAllGlobals();
  });
});
