import { readFileSync } from 'node:fs';
import { fromRoot } from '@wp/config/paths';
import { reportStateDir } from '@wp/config/runtime';
import { describe, expect, it } from 'vitest';

// Without the volume every deploy, and every recreated container, starts a fresh error budget.
const dir = reportStateDir({ NODE_ENV: 'production' }, '/tmp', 1);
const compose = readFileSync(fromRoot('docker-compose.prod.yml'), 'utf8');
const dockerfile = readFileSync(fromRoot('Dockerfile'), 'utf8');

/** The block under a line of the given indent, up to the next line at that indent or less. */
function block(text: string, header: RegExp, indent: number): string {
  const rest = text.split(header)[1];
  if (rest === undefined) throw new Error('Missing ' + header.source);
  return rest.split(new RegExp(`^ {0,${indent}}\\S`, 'm'))[0]!;
}

function mounts(body: string, indent: number): string[] | undefined {
  const list = body.split(new RegExp(`^ {${indent}}volumes:\\n`, 'm'))[1];
  if (list === undefined) return undefined;
  const items = list.match(new RegExp(`^(?: {${indent + 2}}(?:- .*|#.*)\\n)+`))?.[0] ?? '';
  return [...items.matchAll(/^ *- (.+)$/gm)].map((match) => match[1]!);
}

const service = (name: string) => block(compose, new RegExp(`^ {2}${name}:\\n`, 'm'), 2);
const stage = (name: string) => {
  const rest = dockerfile.split(new RegExp(`^FROM .+ AS ${name}\\n`, 'm'))[1];
  if (rest === undefined) throw new Error('Missing stage ' + name);
  return rest.split(/^FROM /m)[0]!;
};

describe('error report volume', () => {
  it('is mounted where production keeps the counts in the API, worker and web', () => {
    expect(dir).toBe('/data/reports');
    const server = block(compose, /^x-server: &server\n/m, 0);
    expect(mounts(server, 2)).toContain(`reports:${dir}`);
    for (const name of ['api', 'worker']) {
      expect(service(name)).toMatch(/^ {4}<<: \*server$/m);
      // A volumes key of its own would replace the shared list instead of adding to it.
      expect(mounts(service(name), 4)).toBeUndefined();
    }
    expect(mounts(service('web'), 4)).toEqual([`reports:${dir}`]);
    expect(block(compose, /^volumes:\n/m, 0)).toMatch(/^ {2}reports:$/m);
  });

  it('is created owned by the app user and closed to others in all three images', () => {
    const prepared = (body: string) => {
      const lines = body.replace(/\\\n\s*/g, ' ');
      return [
        `mkdir -p [^\\n]*${dir}`,
        `chown -R 1000:1000 [^\\n]*/data`,
        `chmod 700 ${dir}`,
      ].every((step) => new RegExp(`^RUN [^\\n]*${step}`, 'm').test(lines));
    };
    expect(prepared(stage('server-files'))).toBe(true);
    expect(prepared(stage('web'))).toBe(true);
    for (const name of ['api', 'worker']) {
      expect(stage(name)).toContain('COPY --from=server-files --chown=1000:1000 /data /data');
    }
  });
});
