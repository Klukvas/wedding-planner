/**
 * The text of both Caddyfiles. Their behaviour is run in scripts/smoke/caddy-routes.sh; this pins
 * what must stay the same in the two files and where they meet the API's own limits.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { LIMITS } from '@wp/config/limits';
import { fromRoot } from '@wp/config/paths';
import { LOGO_MAX_BYTES } from '@wp/core/contracts/studio';
import { describe, expect, it } from 'vitest';

const production = readFileSync(fromRoot('deploy/Caddyfile'), 'utf8');
const stand = readFileSync(fromRoot('deploy/Caddyfile.test'), 'utf8');
const MiB = 1024 * 1024;

/** The block that starts with this line, up to its closing brace at the same depth. */
function block(text: string, opening: string): string {
  const start = text.indexOf(opening);
  if (start < 0) throw new Error('Missing ' + opening);
  const indent = text.slice(text.lastIndexOf('\n', start) + 1, start);
  const end = text.indexOf(`\n${indent}}\n`, start);
  return text.slice(start, end + indent.length + 3);
}

const snippet = (text: string, name: string) => block(text, `(${name}) {`);

/** A Caddy path_regexp as a JavaScript one; the only flag used is (?i). */
function pattern(text: string, matcher: string): { methods: string[]; regexp: RegExp } {
  const body = block(text, `@${matcher} {`);
  const source = body.match(/path_regexp (\S+)/)![1]!;
  return {
    methods: body.match(/method ([A-Z ]+)\n/)![1]!.split(' '),
    regexp: new RegExp(source.replace(/^\(\?i\)/, ''), source.startsWith('(?i)') ? 'i' : ''),
  };
}

/** Each multipart route of the API, as method and path. */
function uploadRoutes(): string[] {
  const modules = fromRoot('apps/api/src/modules');
  const routes: string[] = [];
  for (const name of readdirSync(modules, { recursive: true, encoding: 'utf8' })) {
    if (!name.endsWith('.controller.ts')) continue;
    const source = readFileSync(join(modules, name), 'utf8');
    const before = routes.length;
    for (const [, prefix, body] of source.matchAll(
      /@Controller\('([^']+)'\)([\s\S]*?)(?=@Controller|$)/g,
    )) {
      for (const [, method, path] of body!.matchAll(
        /@(Post|Put|Patch)\('([^']*)'\)\s*(?:@\w+\([^)]*\)\s*)*@UseInterceptors\(upload\)/g,
      )) {
        routes.push(`${method!.toUpperCase()} /api/v1/${prefix}/${path}`.replace(/:\w+/g, 'id'));
      }
    }
    // A multipart route declared another way would be missed above.
    if (source.includes('boundedUpload(') && routes.length === before) throw new Error(name);
  }
  return routes.sort();
}

const routed = (text: string, method: string, path: string) =>
  ['logo', 'upload'].filter((matcher) => {
    const { methods, regexp } = pattern(text, matcher);
    return methods.includes(method) && regexp.test(path);
  });

describe('both Caddyfiles', () => {
  it.each(['body_time', 'api', 'api_errors', 'web'])('share the %s snippet', (name) => {
    expect(snippet(stand, name)).toBe(snippet(production, name));
  });

  it('share the API proxy, the stand also keeping the mailbox password', () => {
    const gate = '\t\t# The mailbox password stays at the gate.\n\t\theader_up -Authorization\n';
    expect(snippet(stand, 'api_proxy')).toContain(gate);
    expect(snippet(stand, 'api_proxy').replace(gate, '')).toBe(snippet(production, 'api_proxy'));
  });

  it('share the server timeouts and the log filters', () => {
    for (const opening of ['servers {', 'log default {', 'log errors {']) {
      expect(block(stand, opening), opening).toBe(block(production, opening));
    }
  });

  it.each([
    ['production', production],
    ['stand', stand],
  ])(
    '%s: every request to the API goes through the one proxy that sets both headers',
    (_, text) => {
      expect(text.match(/reverse_proxy api\b/g)).toHaveLength(1);
      const proxy = snippet(text, 'api_proxy');
      expect(proxy).toContain('header_up X-Wp-Internal {env.INTERNAL_API_SECRET}\n');
      expect(proxy).toContain('header_up X-Wp-Client-Ip {remote_host}\n');
      expect(proxy).toContain('header_up -X-Wp-Counter\n');
      // Read when the file is parsed, this form would put the secret into the shown configuration.
      expect(text).not.toContain('{$INTERNAL_API_SECRET}');
      expect(text.match(/import api_proxy\n/g)).toHaveLength(3);
    },
  );

  // The report slot of the web server (browser-reports.controller.ts) lives outside /api/.
  it.each([
    ['production', production],
    ['stand', stand],
  ])('%s: sends nothing outside /api/ to the API', (_, text) => {
    const api = snippet(text, 'api');
    expect(api.match(/import api_proxy\n/g)).toHaveLength(3);
    expect(api.match(/^\thandle .*$/gm)).toEqual(['\thandle /api/* {']);
  });
});

describe('the www name', () => {
  const www = (text: string) => block(text, 'https://www.{$SITE_ADDRESS} {');

  it('only redirects to the site, path and query kept, method kept', () => {
    expect(www(production)).toBe(
      'https://www.{$SITE_ADDRESS} {\n\ttls {$CADDY_ISSUER} {\n\t\ton_demand\n\t}\n\tlog\n' +
        '\tredir https://{$SITE_ADDRESS}{uri} 308\n}\n',
    );
  });

  it('is the same on the stand, which logs no access', () => {
    expect(www(stand)).toBe(www(production).replace('\tlog\n', ''));
  });
});

describe("a stand's previous name", () => {
  const compose = readFileSync(fromRoot('docker-compose.test.yml'), 'utf8');

  it('only redirects to the site, path and query kept, never cached or indexed', () => {
    expect(block(stand, '{$OLD_SITE} {')).toBe(
      '{$OLD_SITE} {\n\t{$OLD_SITE_TLS}\n\theader X-Robots-Tag "noindex, nofollow"\n' +
        '\theader Cache-Control no-store\n\tredir https://{$SITE_ADDRESS}{uri} 308\n}\n',
    );
    expect(snippet(stand, 'stand')).toContain('\theader X-Robots-Tag "noindex, nofollow"\n');
  });

  it('is not in production', () => {
    expect(production).not.toContain('OLD_SITE');
    expect(readFileSync(fromRoot('docker-compose.prod.yml'), 'utf8')).not.toContain('OLD_SITE');
  });

  // Caddy takes an empty site address for a catch-all, and a name it serves over HTTPS gets a
  // certificate. Unset or empty, the name is one nobody asks for, over plain HTTP, without TLS.
  it('comes from compose to Caddy alone, with a harmless stand-in when unset', () => {
    const caddy = compose.slice(compose.indexOf('\n  caddy:\n'), compose.indexOf('\nvolumes:'));
    expect(caddy).toContain('      OLD_SITE: ${OLD_SITE_ADDRESS:-http://old-address.invalid}\n');
    expect(caddy).toContain('      OLD_SITE_TLS: ${OLD_SITE_ADDRESS:+${CADDY_TLS:-}}\n');
    expect(compose.match(/OLD_SITE_ADDRESS/g)).toHaveLength(2);
  });
});

describe('the routes of uploads', () => {
  it('are the multipart routes of the API, and nothing else', () => {
    const routes = uploadRoutes();
    expect(routes).toEqual([
      'POST /api/v1/weddings/id/guests/import/preview',
      'POST /api/v1/weddings/id/site/media',
      'PUT /api/v1/studios/id/brand/logo',
      'PUT /api/v1/weddings/id/budget/vendors/id/contract',
    ]);
    for (const route of routes) {
      const [method, path] = route.split(' ') as [string, string];
      expect(routed(production, method, path), route).toEqual([
        path.endsWith('/logo') ? 'logo' : 'upload',
      ]);
    }
    for (const path of [
      '/api/v1/weddings/id/site/media/id',
      '/api/v1/weddings/id/guests/import/commit',
      '/api/v1/weddings/id/budget/vendors/id',
      '/api/v1/studios/id/brand',
      '/api/v1/guest/id/media/id/photo',
    ]) {
      expect(routed(production, 'POST', path), path).toEqual([]);
    }
  });

  it('take a little more than the API, for the form around the file', () => {
    const size = (matcher: string) => {
      const handled = block(production, `handle ${matcher} {`);
      return Number(handled.match(/max_size (\d+)MiB/)![1]) * MiB;
    };
    expect(size('@upload')).toBeGreaterThan(LIMITS.uploadMaxBytes);
    expect(size('@upload')).toBeLessThanOrEqual(LIMITS.uploadMaxBytes + MiB);
    expect(size('@logo')).toBeGreaterThan(LOGO_MAX_BYTES);
    expect(size('@logo')).toBeLessThanOrEqual(LOGO_MAX_BYTES + MiB);
  });
});

describe('a form sent before the page has its scripts', () => {
  const web = snippet(production, 'web');
  const form = block(web, '@form {');
  const uri = new RegExp(form.match(/vars_regexp \{http\.request\.uri\} (\S+)\n/)![1]!);

  it('loads the page again with GET, on this site', () => {
    expect(form).toContain('\t\tmethod POST\n');
    // Relative: the Host header, which the client chooses, never becomes part of the address.
    expect(block(web, 'handle @form {')).toMatch(
      /^handle @form \{\n\t\tredir \{http\.request\.uri\} 303\n\t\}\n?$/,
    );
    expect(web.indexOf('handle @form {')).toBeLessThan(web.indexOf('handle @body {'));
  });

  it.each(['/', '/login', '/login?next=%2Fapp', '/g/AbC-9_x/rsvp', '/i/AbC-9_x', '/uk/'])(
    'takes %s',
    (path) => expect(uri.test(path)).toBe(true),
  );

  it.each([
    '//evil.test/login',
    '/\\evil.test',
    '/%2F%2Fevil.test',
    '/%5Cevil.test',
    '/login//x',
    'https://evil.test/login',
    '/login?next=\\evil.test',
    '/login\r\nLocation: //evil.test',
  ])('leaves %j to the refusal', (path) => expect(uri.test(path)).toBe(false));
});

describe('the API server', () => {
  const main = readFileSync(fromRoot('apps/api/src/main.ts'), 'utf8');
  const bootstrap = readFileSync(fromRoot('apps/api/src/bootstrap.ts'), 'utf8');
  const ms = (name: string) =>
    Number(main.match(new RegExp(`${name} = ([\\d_]+);`))![1]!.replace(/_/g, ''));
  const seconds = (text: string, pattern: RegExp) => {
    const [, value, unit] = text.match(pattern)!;
    return Number(value) * (unit === 'm' ? 60 : 1);
  };

  it('keeps idle connections longer than Caddy, so Caddy never reuses a closed one', () => {
    expect(ms('keepAliveTimeout')).toBeGreaterThan(
      seconds(production, /keepalive (\d+)(s|m)\n/) * 1000,
    );
  });

  it('gives a request longer than Caddy gives a body', () => {
    expect(ms('requestTimeout')).toBeGreaterThan(
      seconds(production, /read_body (\d+)(s|m)\n/) * 1000,
    );
  });

  it('parses JSON up to the size Caddy lets through', () => {
    expect(bootstrap).toContain("app.useBodyParser('json', { limit: '1mb' });");
    expect(block(production, 'handle {\n\t\t\trequest_body {')).toContain('max_size 1MiB\n');
  });

  it('counts bodies on every path before any parser, the routes outside api/v1 included', () => {
    // Mounted without a path, so the prefix and its exclusions do not narrow it.
    const admission = bootstrap.indexOf('  app.use(bodyAdmission(config.internalApiSecret));\n');
    expect(admission).toBeGreaterThan(0);
    expect(admission).toBeLessThan(bootstrap.indexOf('app.useBodyParser('));
    expect(admission).toBeLessThan(bootstrap.indexOf('app.setGlobalPrefix('));
  });
});
