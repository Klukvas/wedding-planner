import { readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { NextRequest } from 'next/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { negotiateLocale } from '../src/i18n/locale.js';
import { loadMessages, NAMESPACES } from '../src/i18n/messages.js';
import { browserIp, internalHeaders } from '../src/lib/security/forwarding.js';
import { contentSecurityPolicy, isPrivatePath, pageHeaders } from '../src/lib/security/headers.js';
import { config as proxyConfig, proxy } from '../src/proxy.js';

describe('page headers', () => {
  it.each(['/i/token', '/g/abc', '/g/abc/rsvp', '/find/slug', '/t/token', '/reset'])(
    'keeps %s out of search engines and referrers',
    (path) => {
      expect(pageHeaders(path, false)).toMatchObject({
        'Referrer-Policy': 'no-referrer',
        'X-Robots-Tag': 'noindex, nofollow',
      });
    },
  );

  it('prevents storage of shared day plans', () => {
    expect(pageHeaders('/t/token', true)['Cache-Control']).toBe('private, no-store');
  });

  it('leaves public pages indexable', () => {
    for (const path of ['/uk', '/login', '/invitation', '/guests']) {
      expect(isPrivatePath(path), path).toBe(false);
    }
    expect(pageHeaders('/uk', true)['Strict-Transport-Security']).toBeDefined();
  });

  it('allows only nonced scripts, without eval in production', () => {
    const csp = contentSecurityPolicy({ nonce: 'abc', isDev: false, https: true });
    expect(csp).toContain("script-src 'self' 'nonce-abc' 'strict-dynamic'");
    expect(csp).not.toContain('unsafe-eval');
    expect(csp).toContain("frame-ancestors 'none'");
    expect(contentSecurityPolicy({ nonce: 'a', isDev: false, https: false })).not.toContain(
      'upgrade-insecure',
    );
  });
});

describe('counter policy', () => {
  // The policy as it was before the counter existed: an unset key must not change one byte.
  const before = (nonce: string, isDev: boolean, https: boolean) =>
    [
      "default-src 'self'",
      `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${isDev ? " 'unsafe-eval'" : ''}`,
      isDev ? "style-src 'self' 'unsafe-inline'" : `style-src 'self' 'nonce-${nonce}'`,
      "style-src-attr 'unsafe-inline'",
      "img-src 'self' data: blob:",
      "font-src 'self'",
      `connect-src 'self'${isDev ? ' ws: wss:' : ''}`,
      "worker-src 'self' blob:",
      "object-src 'none'",
      "base-uri 'self'",
      "form-action 'self'",
      "frame-ancestors 'none'",
      ...(https ? ['upgrade-insecure-requests'] : []),
    ].join('; ');

  it('stays byte-identical without the counter', () => {
    for (const isDev of [false, true]) {
      for (const https of [false, true]) {
        const expected = before('abc', isDev, https);
        expect(contentSecurityPolicy({ nonce: 'abc', isDev, https })).toBe(expected);
        expect(contentSecurityPolicy({ nonce: 'abc', isDev, https, counter: false })).toBe(
          expected,
        );
      }
    }
  });

  it('opens only script and connect sources to the counter', () => {
    const csp = contentSecurityPolicy({ nonce: 'abc', isDev: false, https: true, counter: true });
    expect(csp).toContain(
      "script-src 'self' 'nonce-abc' 'strict-dynamic' https://in.metrilark.com;",
    );
    expect(csp).toContain("connect-src 'self' https://in.metrilark.com;");
    expect(csp.match(/metrilark/g)).toHaveLength(2);
  });
});

describe('counter in the proxy', () => {
  const KEY = 'mlk_prod_pk_0123456789abcdefghjkmnpqrstvwxyz0';
  afterEach(() => vi.unstubAllEnvs());

  const request = (path: string, headers: Record<string, string> = {}) =>
    proxy(new NextRequest(`https://wedding.example${path}`, { headers }));
  // Next hands the rewritten request headers to rendering through these response headers.
  const forwarded = (response: Response, name: string) =>
    response.headers.get(`x-middleware-request-${name}`);
  const on = () => {
    vi.stubEnv('METRILARK_PROJECT_KEY', KEY);
    vi.stubEnv('WEB_ORIGIN', 'https://wedding.example');
  };

  it('opens a public page of our host for the counter', () => {
    on();
    const response = request('/uk/pricing', { host: 'wedding.example' });
    expect(forwarded(response, 'x-wp-counter')).toBe('1');
    expect(response.headers.get('content-security-policy')).toContain('in.metrilark.com');
  });

  it.each([
    ['a private page', '/login', {}],
    ['a cabinet page', '/app/w/abc/guests', { cookie: 'wp_session=x' }],
    ['another host', '/uk', { host: 'studio.wedding.example' }],
    ['Do Not Track', '/uk', { dnt: '1' }],
    ['Global Privacy Control', '/uk', { 'sec-gpc': '1' }],
  ])('keeps the policy closed on %s, whatever the client claims', (_name, path, extra) => {
    on();
    const response = request(path, { host: 'wedding.example', 'x-wp-counter': '1', ...extra });
    expect(forwarded(response, 'x-wp-counter')).toBeNull();
    expect(response.headers.get('content-security-policy')).not.toContain('metrilark');
  });

  it('drops a spoofed header without a key, and before the API rewrite', () => {
    vi.stubEnv('METRILARK_PROJECT_KEY', '');
    const page = request('/uk', { host: 'wedding.example', 'x-wp-counter': '1' });
    expect(forwarded(page, 'x-wp-counter')).toBeNull();
    expect(page.headers.get('content-security-policy')).not.toContain('metrilark');
    on();
    const api = request('/api/health', { host: 'wedding.example', 'x-wp-counter': '1' });
    expect(api.headers.get('x-middleware-rewrite')).toBeTruthy();
    expect(forwarded(api, 'x-wp-counter')).toBeNull();
  });
});

describe('the internal report slot', () => {
  afterEach(() => vi.unstubAllEnvs());

  it.each([
    '/internal/browser-reports',
    '/api/../internal/browser-reports',
    '/api/%2e%2e/internal/browser-reports',
    '/api/%2E%2E/internal/browser-reports',
    '/api//../internal/browser-reports',
    '//internal/browser-reports',
    '/API/../internal/browser-reports',
    '/Internal/Browser-Reports',
  ])('is never reached through the proxy: %s', (path) => {
    vi.stubEnv('API_INTERNAL_URL', 'http://api.internal:4000');
    const response = proxy(new NextRequest(`https://wedding.example${path}`));
    const rewrite = response.headers.get('x-middleware-rewrite');
    // Only the public prefix goes to the API, and the slot lives outside it.
    if (rewrite) expect(new URL(rewrite).pathname).toMatch(/^\/api\//);
    expect(rewrite ?? '').not.toMatch(/api\.internal:4000\/internal/i);
  });
});

describe('proxy matcher', () => {
  // Next's own compiler of the matcher, so the test sees what the server runs. It has no types.
  const { getMiddlewareMatchers } = createRequire(import.meta.url)(
    'next/dist/build/analysis/get-page-static-info.js',
  ) as { getMiddlewareMatchers: (matcher: string[], config: object) => { regexp: string }[] };
  const matches = (path: string) =>
    getMiddlewareMatchers(proxyConfig.matcher, {}).some(({ regexp }) =>
      new RegExp(regexp).test(path),
    );

  it('leaves error reports out, so their body is not copied on the way', () => {
    expect(matches('/monitoring')).toBe(false);
    for (const path of ['/uk', '/app/w/abc', '/api/v1/health', '/monitoringx', '/uk/monitoring']) {
      expect(matches(path), path).toBe(true);
    }
  });
});

describe('client address', () => {
  it('counts trusted proxies from the right', () => {
    expect(browserIp('6.6.6.6, 203.0.113.9', 1)).toBe('203.0.113.9');
    expect(browserIp('6.6.6.6, 203.0.113.9, 10.0.0.1', 2)).toBe('203.0.113.9');
    expect(browserIp('203.0.113.9', 3)).toBe('203.0.113.9');
    expect(browserIp(null, 1)).toBe('unknown');
  });

  it('carries the internal secret', () => {
    expect(internalHeaders('1.2.3.4', { INTERNAL_API_SECRET: 's' })).toEqual({
      'x-wp-internal': 's',
      'x-wp-client-ip': '1.2.3.4',
    });
  });
});

describe('locale', () => {
  it('prefers the chosen cookie, then the browser order, then Ukrainian', () => {
    expect(negotiateLocale('pl', 'en')).toBe('pl');
    expect(negotiateLocale(undefined, 'de-DE, en;q=0.6, pl-PL;q=0.9')).toBe('pl');
    expect(negotiateLocale('xx', 'de')).toBe('uk');
    expect(negotiateLocale(undefined, null)).toBe('uk');
  });

  it('loads every namespace that exists', async () => {
    const files = readdirSync(fileURLToPath(new URL('../../../messages/uk', import.meta.url)));
    expect(files.map((f) => f.replace('.json', '')).sort()).toEqual([...NAMESPACES]);
    expect(Object.keys(await loadMessages('pl'))).toEqual([...NAMESPACES]);
  });
});
