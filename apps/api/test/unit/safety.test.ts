import { Writable } from 'node:stream';
import type { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { describe, expect, it } from 'vitest';
import { AccessGuard } from '../../src/access/access.guard.js';
import { Csrf } from '../../src/access/csrf.js';
import { clientIp } from '../../src/common/client-ip.js';
import { createLogger, serializeRequest } from '../../src/common/logger.js';
import { loadConfig } from '../../src/config/env.js';
import { Sealer } from '../../src/infra/sealer.js';
import { renderEmail } from '../../src/mail/layout.js';

function capture() {
  let output = '';
  const stream = new Writable({
    write(chunk, _encoding, done) {
      output += String(chunk);
      done();
    },
  });
  return { stream, read: () => output };
}

describe('logging', () => {
  it('masks tokens in URLs, referers and errors and drops secret headers', () => {
    const { stream, read } = capture();
    const logger = createLogger('info', stream);
    logger.info({
      req: {
        id: 1,
        method: 'GET',
        url: '/i/SECRETTOKEN?token=OTHERSECRET',
        query: { token: 'OTHERSECRET' },
        params: { token: 'SECRETTOKEN' },
        headers: {
          referer: 'https://x.test/t/SHARESECRET',
          cookie: 'wp_session=COOKIESECRET',
          'x-csrf-token': 'CSRFSECRET',
        },
      },
    });
    logger.error({ err: new Error('failed for /find/SLUGSECRET') }, 'x');
    logger.info({ user: { email: 'a@b.test', password: 'pw-secret' } });
    expect(read()).not.toMatch(/SECRET|a@b\.test|pw-secret/);
    expect(read()).toContain('/i/[redacted]');
  });

  it('keeps only method, URL and harmless headers of a request', () => {
    const out = serializeRequest({ method: 'GET', url: '/a', headers: { cookie: 'x' } });
    expect(JSON.stringify(out)).not.toContain('cookie');
  });
});

describe('access guard', () => {
  it('refuses a route that declares no access rule', async () => {
    const unused = undefined as never;
    const guard = new AccessGuard(
      new Reflector(),
      unused,
      unused,
      unused,
      unused,
      unused,
      unused,
      createLogger('silent'),
    );
    const context = {
      getHandler: () => function undecorated() {},
      getClass: () => class Undecorated {},
    } as unknown as ExecutionContext;
    await expect(guard.canActivate(context)).rejects.toMatchObject({ code: 'forbidden' });
  });
});

describe('origins and client address', () => {
  const csrf = (env: Record<string, string>) => new Csrf(loadConfig(env));

  it('allows the web origin, extras and studio subdomains of the brand domain only', () => {
    const check = csrf({
      WEB_ORIGIN: 'https://wedding.example',
      BRAND_DOMAIN: 'wedding.example',
      EXTRA_ORIGINS: 'https://preview.example',
    });
    expect(check.isAllowedOrigin('https://wedding.example')).toBe(true);
    expect(check.isAllowedOrigin('https://studio.wedding.example')).toBe(true);
    expect(check.isAllowedOrigin('https://preview.example')).toBe(true);
    for (const origin of [
      'http://studio.wedding.example',
      'https://a.b.wedding.example',
      'https://evilwedding.example',
      'https://wedding.example.evil.test',
      'null',
      undefined,
    ]) {
      expect(check.isAllowedOrigin(origin), String(origin)).toBe(false);
    }
  });

  it('trusts the forwarded address only with the internal secret', () => {
    const request = (headers: Record<string, string>) =>
      ({ headers, socket: { remoteAddress: '10.0.0.2' } }) as unknown as Request;
    const headers = { 'x-wp-client-ip': '203.0.113.9' };
    expect(clientIp(request({ ...headers, 'x-wp-internal': 's3cret' }), 's3cret')).toBe(
      '203.0.113.9',
    );
    expect(clientIp(request({ ...headers, 'x-wp-internal': 'wrong' }), 's3cret')).toBe('10.0.0.2');
    expect(clientIp(request(headers), 's3cret')).toBe('10.0.0.2');
  });
});

describe('sealed payloads and mail layout', () => {
  it('round-trips and detects tampering', () => {
    const sealer = new Sealer('secret');
    const sealed = sealer.seal({ url: 'https://x.test/?token=abc' });
    expect(sealed).not.toContain('token');
    expect(sealer.open(sealed)).toEqual({ url: 'https://x.test/?token=abc' });
    expect(() => new Sealer('other').open(sealed)).toThrow();
  });

  it('escapes everything that comes from users', () => {
    const { html, text } = renderEmail({
      locale: 'pl',
      brandName: 'Brand',
      subject: 'S',
      heading: '<script>alert(1)</script>',
      paragraphs: ['A & B "quoted"'],
      action: { label: 'Go', url: 'https://x.test/?a="><img>' },
    });
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<img>');
    expect(html).toContain('A &amp; B &quot;quoted&quot;');
    expect(text).toContain('Go: https://x.test/');
  });
});
