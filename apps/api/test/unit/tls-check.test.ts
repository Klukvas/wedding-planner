/** Which www names the certificate check approves; Caddy only redirects them to the site. */
import { describe, expect, it } from 'vitest';
import { isWwwHost } from '../../src/modules/billing/billing.service.js';

describe('the www name of the site', () => {
  it('is approved for a registered domain of two labels', () => {
    expect(isWwwHost('www.mirtelia.com', 'mirtelia.com')).toBe(true);
    expect(isWwwHost('www.mirtelia.com', 'Mirtelia.com')).toBe(true);
  });

  it.each([
    ['www.1.2.3.4.sslip.io', '1.2.3.4.sslip.io'],
    ['www.app.localhost', 'app.localhost'],
    ['www.localhost', 'localhost'],
    ['www.routes.test', 'routes.test'],
    ['www.site.example', 'site.example'],
    ['www.shop.invalid', 'shop.invalid'],
    ['www.home.local', 'home.local'],
    ['www.name.co.uk', 'name.co.uk'],
    ['www.kvity.mirtelia.com', 'mirtelia.com'],
    ['www.www.mirtelia.com', 'mirtelia.com'],
    ['x.www.mirtelia.com', 'mirtelia.com'],
    ['www.other.com', 'mirtelia.com'],
    ['www.mirtelia.com.', 'mirtelia.com'],
    ['mirtelia.com', 'mirtelia.com'],
    ['wwwmirtelia.com', 'mirtelia.com'],
    ['www.mirtelia.com', 'mirtelia.com.'],
    ['www.-a.com', '-a.com'],
  ])('is refused for %s when the site is %s', (host, domain) => {
    expect(isWwwHost(host, domain)).toBe(false);
  });
});
