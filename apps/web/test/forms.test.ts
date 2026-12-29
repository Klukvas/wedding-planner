/**
 * A form sent before the page's scripts have loaded is sent by the browser itself. Without
 * method="post" that is a GET, which puts every field, a password too, into the address, the
 * history and the access log. With it the edge answers 303 and the page loads again
 * (deploy/Caddyfile, "web").
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const source = fileURLToPath(new URL('../src', import.meta.url));

/** Searches by design, whose fields belong in the address. None so far. */
const SEARCHES: string[] = [];

/** The opening tag from `<form` to its closing `>`, skipping `>` inside JSX expressions. */
function openingTag(text: string, start: number): string {
  let depth = 0;
  for (let i = start; i < text.length; i += 1) {
    const char = text[i];
    if (char === '{') depth += 1;
    else if (char === '}') depth -= 1;
    else if (char === '>' && depth === 0) return text.slice(start, i + 1);
  }
  throw new Error('Unclosed <form> tag');
}

function forms(): { where: string; tag: string }[] {
  const found: { where: string; tag: string }[] = [];
  for (const name of readdirSync(source, { recursive: true, encoding: 'utf8' })) {
    if (!name.endsWith('.tsx')) continue;
    const text = readFileSync(join(source, name), 'utf8');
    for (const match of text.matchAll(/<form\b/g)) {
      const line = text.slice(0, match.index).split('\n').length;
      found.push({ where: `${name}:${line}`, tag: openingTag(text, match.index) });
    }
  }
  return found;
}

/** The auth forms spread the props of useAuthForm. */
const authProps = readFileSync(join(source, 'components/auth/use-auth-form.ts'), 'utf8');

const posts = (tag: string) =>
  /\smethod="post"[\s/>]/.test(tag) ||
  (/\{\.\.\.formProps\}/.test(tag) && /formProps: \{[^}]*\bmethod: 'post',/.test(authProps));

describe('forms of the site', () => {
  it('are all found', () => {
    expect(forms().length).toBeGreaterThan(30);
  });

  it('are sent with POST, so a browser without scripts keeps the fields out of the address', () => {
    const without = forms()
      .filter(({ where, tag }) => !SEARCHES.includes(where.split(':')[0]!) && !posts(tag))
      .map(({ where }) => where);
    expect(without).toEqual([]);
  });
});
