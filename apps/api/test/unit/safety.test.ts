import { OperatorAlert, scrubEvent } from '../../src/providers/sentry.js';
import { Writable } from 'node:stream';
import type { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { contactPhone } from '@wp/core/timeline';
import type { Request } from 'express';
import { describe, expect, it } from 'vitest';
import { AccessGuard } from '../../src/access/access.guard.js';
import { Csrf } from '../../src/access/csrf.js';
import { clientIp, normalizeIp } from '../../src/common/client-ip.js';
import { createLogger, NestPinoLogger, serializeRequest } from '../../src/common/logger.js';
import { loadConfig } from '../../src/config/env.js';
import { runWithDeadline } from '../../src/infra/queues.js';
import { RateLimiter } from '../../src/infra/rate-limiter.js';
import { createRedis } from '../../src/infra/redis.js';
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

  it('redacts private phone fields, request bodies, queries and database failures', () => {
    const { stream, read } = capture();
    const logger = createLogger('info', stream);
    const phone = '+380670013945';
    const fields = { phone, phoneE164: phone, vendorPhone: phone, sourcePhone: phone };
    logger.info({ ...fields, contact: fields, data: { vendorPhoneChange: fields } });
    logger.info({ data: { contacts: [fields, { vendorPhoneChange: fields }] } });
    logger.info({ data: { view: { contacts: [fields] } } });
    logger.info({
      req: {
        method: 'POST',
        url: `/timeline/contacts?phone=${phone}`,
        headers: { referer: `https://test/contacts?phone=${phone}` },
        body: fields,
      },
    });
    logger.error({
      err: Object.assign(new Error(`Invalid value ${phone}`), { severity: 'ERROR', code: '23514' }),
    });
    expect(read()).toContain('Database error');
    expect(read()).not.toContain('380670013945');
  });

  it('masks ambiguous numeric segments and international numbers in request and referer paths', () => {
    expect(
      serializeRequest({
        url: '/guests/123456789012/+380670013945',
        headers: { referer: 'https://test/contacts/%2B380670013945' },
      }),
    ).toMatchObject({
      url: '/guests/[redacted]/[redacted]',
      headers: { referer: 'https://test/contacts/[redacted]' },
    });
  });

  it('masks every accepted generated phone format in raw and encoded log fields', () => {
    const { stream, read } = capture();
    const logger = createLogger('info', stream);
    const candidates = new Set([
      '67.123.45.67',
      '50.123.45.67',
      '22.123.45.67',
      '+ 683 4000',
      '+ 290 21234',
    ]);
    for (const number of [
      '+6834000',
      '+29021234',
      '+380671234567',
      '501234567',
      '0671234567',
      '200111',
      '1234567',
      '60011111',
      '00491234567890123',
    ]) {
      for (const separator of [
        '',
        ' ',
        '.',
        '-',
        '(',
        ')',
        ' (',
        ') ',
        ' - ',
        '\u00a0',
        '\u2003',
        '\u202f',
        '‑',
        '–',
        '—',
        '−',
        '\u{10ead}',
      ]) {
        candidates.add(number.split('').join(separator));
        for (let i = 1; i < number.length; i++) {
          candidates.add(number.slice(0, i) + separator + number.slice(i));
          candidates.add(
            number.slice(0, i) + separator + number.slice(i, i + 2) + ')' + number.slice(i + 2),
          );
        }
      }
    }
    const inputs: string[] = [];
    for (const phone of candidates) {
      if (!contactPhone(phone, 'Europe/Kyiv')) continue;
      const encoded = Array.from(Buffer.from(phone), (byte) => '%' + byte.toString(16)).join('');
      for (const value of new Set([phone, encodeURIComponent(phone), encoded])) {
        inputs.push(value);
        logger.info(
          {
            req: {
              url: '/contacts/' + value,
              headers: { referer: 'https://test/contacts/' + value },
            },
            err: new Error('call ' + value),
          },
          'call ' + value,
        );
      }
    }
    expect(inputs.length).toBeGreaterThan(300);
    const lines = read().trim().split('\n');
    expect(lines).toHaveLength(inputs.length);
    for (const [index, line] of lines.entries()) {
      const { req, msg, err } = JSON.parse(line);
      for (const value of [req.url, req.headers.referer, msg, err.message]) {
        expect(decodeURIComponent(value), inputs[index]).toContain('[redacted]');
        expect(decodeURIComponent(value), inputs[index]).not.toMatch(/\d/);
      }
    }
  });

  it('keeps an address readable only in its structured field', () => {
    const { stream, read } = capture();
    const ip = '67.123.45.67';
    createLogger('info', stream).info({ ip, msg: ip });
    expect(JSON.parse(read())).toMatchObject({ ip, msg: '[redacted]' });
  });

  it('masks phone segments on contact routes without masking UUIDs', () => {
    const { stream, read } = capture();
    const id = '12345678-9abc-4def-8123-123456789012';
    createLogger('info', stream).info({
      req: {
        url: '/weddings/' + id + '/timeline/contacts/380670013945/refresh-vendor-phone',
        headers: {
          referer: 'https://test/contacts/0670013945',
          'user-agent': 'Client/380670013946 (+38 067 001-39-47)',
        },
      },
    });
    expect(read()).toContain(id);
    expect(read()).not.toMatch(/67001394|001-39-47/);
    expect(read()).toContain('/contacts/[redacted]/refresh-vendor-phone');
    expect(read()).toContain('https://test/contacts/[redacted]');
  });

  it('drops the user agent and masks a phone before a dash in both copies of an error', () => {
    const { stream, read } = capture();
    const logger = createLogger('info', stream);
    logger.info({ req: { headers: { 'user-agent': 'Verify (067-001-39-45 - mobile)' } } });
    logger.error(new Error('Invalid phone: 067-001-39-45 - validation failed'));

    expect(read()).not.toMatch(/user-agent|Verify|067-001-39-45/);
    const message = 'Invalid phone: [redacted] - validation failed';
    expect(JSON.parse(read().split('\n')[1]!)).toMatchObject({ msg: message, err: { message } });
  });

  it('masks mixed-case tokens and formatted paths in the whole log', () => {
    const { stream, read } = capture();
    const logger = createLogger('info', stream);
    logger.info({
      req: { url: '/PUBLIC/Timeline-Shares/SECRET', headers: { referer: '/T/SECRET' } },
    });
    logger.error(new Error('failed /FiNd/SECRET'));
    logger.info('/I/SECRET');
    logger.error('SECRET message %s %s', 'SECRET stack', 'SECRET context');
    new NestPinoLogger(logger).warn('/JoIn/SECRET', '/t/SECRET');
    logger.info({ req: { url: '/guests/123456789012/%2B380%20(67)%20001-39-45' } });
    expect(read()).not.toMatch(/SECRET|%2B380|001-39/);
    expect(read()).toContain('/guests/[redacted]/[redacted]');
  });

  it('keeps only method, URL and harmless headers of a request', () => {
    const out = serializeRequest({ method: 'GET', url: '/a', headers: { cookie: 'x' } });
    expect(JSON.stringify(out)).not.toContain('cookie');
  });
});

describe('database errors', () => {
  // Shaped like the driver adapter errors: the values sit in the message and in the metadata.
  class PrismaClientKnownRequestError extends Error {
    code = 'P2002';
    meta = {
      driverAdapterError: {
        cause: {
          originalCode: '23505',
          originalMessage: 'key (text)=(ROWSECRET)',
          constraint: { index: 'DietaryNote_guestId_key' },
        },
      },
    };
  }
  const error = new PrismaClientKnownRequestError('Invalid invocation:\n  ROWSECRET\n');

  it('are logged as type, code, constraint and frames only', () => {
    const { stream, read } = capture();
    const logger = createLogger('info', stream);
    logger.error({ err: error }, 'x');
    const nest = new NestPinoLogger(logger);
    nest.error(error.message, error.stack, 'PRIVATE_CONTEXT');
    nest.error(error);
    expect(read().trim().split('\n')).toHaveLength(3);
    expect(read()).not.toMatch(/ROWSECRET|PRIVATE_CONTEXT/);
    expect(JSON.parse(read().split('\n')[0]!).err).toMatchObject({
      type: 'PrismaClientKnownRequestError',
      message: 'Database error',
      code: 'P2002',
      constraint: 'DietaryNote_guestId_key',
      stack: expect.stringContaining('safety.test'),
    });
  });
});

describe('address normalisation', () => {
  it('reduces IPv6 to its /64 and unwraps mapped IPv4', () => {
    expect(normalizeIp('2001:DB8:1:2:aaaa:bbbb:cccc:dddd')).toBe('2001:db8:1:2::/64');
    expect(normalizeIp('2001:db8::1')).toBe('2001:db8:0:0::/64');
    expect(normalizeIp('::ffff:203.0.113.9')).toBe('203.0.113.9');
    expect(normalizeIp('::ffff:cb00:7109')).toBe('203.0.113.9');
    expect(normalizeIp('fe80::1%eth0')).toBe('fe80:0:0:0::/64');
    expect(normalizeIp('203.0.113.9')).toBe('203.0.113.9');
    expect(normalizeIp('unknown')).toBe('unknown');
  });
});

describe('rate limiter without Redis', () => {
  it('answers unavailable, not an internal error', async () => {
    const redis = createRedis('redis://127.0.0.1:1/0', 'commands');
    redis.on('error', () => {});
    const attempt = new RateLimiter(redis).attempt([
      { key: 'k', windowSeconds: 60, maxAttempts: 1 },
    ]);
    await expect(attempt).rejects.toMatchObject({ code: 'unavailable', status: 503 });
    redis.disconnect();
  });
});

describe('job time limit', () => {
  it('aborts the signal and waits for the handler before giving up the slot', async () => {
    let finish!: () => void;
    let signal!: AbortSignal;
    let settled = false;
    const run = runWithDeadline((given) => {
      signal = given;
      return new Promise<void>((resolve) => (finish = resolve));
    }, 5).finally(() => (settled = true));
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect([signal.aborted, settled]).toEqual([true, false]);
    finish();
    await run;
    expect(settled).toBe(true);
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

  it('allows studio subdomains of a local stack, and of nothing else named localhost', () => {
    const local = csrf({ WEB_ORIGIN: 'http://localhost:3000', BRAND_DOMAIN: 'localhost' });
    expect(local.isAllowedOrigin('http://kvity.localhost:3000')).toBe(true);
    for (const origin of ['http://kvity.localhost:4000', 'http://a.b.localhost:3000']) {
      expect(local.isAllowedOrigin(origin), origin).toBe(false);
    }
    // A production address with the domain left at its default.
    const unset = csrf({ WEB_ORIGIN: 'https://wedding.example', BRAND_DOMAIN: 'localhost' });
    expect(unset.isAllowedOrigin('https://kvity.localhost')).toBe(false);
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

describe('error reports', () => {
  const event = () => ({
    type: undefined,
    message: 'Olena Kovalenko',
    breadcrumbs: [{ message: 'Olena Kovalenko' }],
    request: { url: 'https://x.test/a', data: 'Olena Kovalenko' },
    exception: { values: [{ type: 'Error', value: 'Olena Kovalenko: peanuts' }] },
  });

  it('carry the type and a fixed code, never the message', () => {
    const error = Object.assign(new Error('Olena Kovalenko: peanuts'), { code: 'ECONNRESET' });
    const sent = scrubEvent(event(), { originalException: error });
    expect(JSON.stringify(sent)).not.toMatch(/Olena|peanut/);
    expect(sent.exception.values[0]).toEqual({ type: 'Error', value: 'ECONNRESET' });
  });

  it.each([
    ['GET /api/v1/public/unsubscribe/tok3n?group=a#b', 'GET /api/v1/public/unsubscribe/[redacted]'],
    ['POST /api/v1/public/finder/olena/search', 'POST /api/v1/public/finder/[redacted]'],
    ['GET /api/v1/public/brand/kovalenko', 'GET /api/v1/public/brand/[redacted]'],
    ['GET /api/v1/public/weddings/pub1', 'GET /api/v1/public/weddings/[redacted]'],
    ['PUT /API//v1/Guest/pub1/rsvp', 'PUT /API//v1/Guest/[redacted]'],
    // A word we do not know after /public may be a token of a route added later.
    ['GET /api/v1/public/olena', 'GET /api/v1/public/[redacted]'],
    ['POST /api/v1/public/guest-sessions?token=x', 'POST /api/v1/public/guest-sessions'],
    ['GET /api/v1/weddings/c1/guests?q=Olena', 'GET /api/v1/weddings/c1/guests'],
  ])('name the route without tokens, ids or query: %s', (raw, expected) => {
    const url = `https://api.x.test${raw.slice(raw.indexOf(' ') + 1)}`;
    const sent = scrubEvent(
      { type: undefined, transaction: raw, request: { method: 'GET', url } },
      { originalException: new Error('x') },
    );
    expect(sent.transaction).toBe(expected);
    expect(sent.request).toEqual({
      method: 'GET',
      url: `https://api.x.test${expected.slice(expected.indexOf(' ') + 1)}`,
    });
  });

  it.each([
    ['https://API.X.TEST//API//V1//PUBLIC//WEDDINGS//kovalenko', 'kovalenko'],
    ['https://api.x.test//api//v1//guest//pub1//rsvp', 'pub1'],
    ['HTTPS://API.X.TEST/API/V1/GUEST/Olena', 'Olena'],
    ['https://api.x.test/api/v1/public/weddings%2Fkovalenko', 'kovalenko'],
    ['https://api.x.test/api/v1/public/weddings%2fkovalenko/rsvp', 'kovalenko'],
    ['https://api.x.test/api/v1/public%2Fbrand%2Fkovalenko', 'kovalenko'],
    ['https://api.x.test/api/v1/guest%2Folena', 'olena'],
    ['https://api.x.test/api%2Fv1%2Fpublic%2Ffinder%2Folena', 'olena'],
  ])('keep odd spellings of public routes out: %s', (url, secret) => {
    const sent = scrubEvent(
      { type: undefined, transaction: `GET ${url}`, request: { method: 'GET', url } },
      { originalException: new Error('x') },
    );
    expect(JSON.stringify(sent)).not.toContain(secret);
  });

  it('leave a bare public area as it is', () => {
    for (const path of ['/api/v1/guest', '/api/v1/public', 'GET /api/v1/guest']) {
      const sent = scrubEvent(
        { type: undefined, transaction: path },
        { originalException: new Error('x') },
      );
      expect(sent.transaction).toBe(path);
    }
  });

  it('keep the operator alerts we write ourselves', () => {
    const sent = scrubEvent(
      { type: undefined, exception: { values: [{ type: 'Error', value: 'payment 7' }] } },
      { originalException: new OperatorAlert('payment 7') },
    );
    expect(sent.exception!.values![0]!.value).toBe('payment 7');
  });
});
