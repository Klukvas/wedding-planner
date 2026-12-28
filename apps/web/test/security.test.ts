import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { negotiateLocale } from '../src/i18n/locale.js';
import { loadMessages, NAMESPACES } from '../src/i18n/messages.js';
import { browserIp, internalHeaders } from '../src/lib/security/forwarding.js';
import { contentSecurityPolicy, isPrivatePath, pageHeaders } from '../src/lib/security/headers.js';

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
