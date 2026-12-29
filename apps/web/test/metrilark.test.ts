import { readdirSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LOCALES } from '@wp/config/locales';
import { describe, expect, it } from 'vitest';
import {
  campaignOk,
  counterAllowed,
  isCountedPath,
  METRILARK_ENDPOINT,
  METRILARK_INTEGRITY,
  METRILARK_SCRIPT,
  metrilarkKey,
  metrilarkKeyProblem,
} from '../src/lib/metrilark/config.js';
import {
  mountCounter,
  type CounterDocument,
  type CounterScript,
  type CounterWindow,
  type Metrilark,
} from '../src/lib/metrilark/loader.js';

const KEY = `mlk_prod_pk_${'0123456789abcdefghjkmnpqrstvwxyz0'}`;
const ORIGIN = 'https://wedding.example';

describe('project key', () => {
  it('accepts both key kinds and treats empty as off', () => {
    expect(metrilarkKey({ METRILARK_PROJECT_KEY: KEY })).toBe(KEY);
    expect(metrilarkKey({ METRILARK_PROJECT_KEY: KEY.replace('prod', 'stg') })).toBeDefined();
    expect(metrilarkKey({})).toBeUndefined();
    expect(metrilarkKeyProblem({})).toBeNull();
    expect(metrilarkKeyProblem({ METRILARK_PROJECT_KEY: '' })).toBeNull();
  });

  it.each([
    'mlk_prod_sk_0123456789abcdefghjkmnpqrstvwxyz0',
    `${KEY}0`,
    KEY.slice(0, -1),
    KEY.toUpperCase(),
    KEY.replace(/.$/, 'u'),
    ` ${KEY}`,
  ])('refuses a malformed key without printing it: %s', (value) => {
    expect(metrilarkKey({ METRILARK_PROJECT_KEY: value })).toBeUndefined();
    const problem = metrilarkKeyProblem({ METRILARK_PROJECT_KEY: value });
    expect(problem).toContain('METRILARK_PROJECT_KEY');
    expect(problem).not.toContain(value.trim());
  });
});

/** Every page route of the app, with sample values for its parameters. */
function appPaths(): string[] {
  const root = fileURLToPath(new URL('../src/app', import.meta.url));
  const found: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.name === 'page.tsx') found.push(relative(root, dir));
    }
  };
  walk(root);
  return found.flatMap((dir) => {
    const segments = dir
      .split(sep)
      .filter((segment) => segment && !/^\(.*\)$/.test(segment))
      .map((segment) => (/^\[.*\]$/.test(segment) && segment !== '[locale]' ? 'abc' : segment));
    const path = `/${segments.join('/')}`;
    return path.includes('[locale]')
      ? LOCALES.map((locale) => path.replace('[locale]', locale))
      : [path];
  });
}

describe('counted paths', () => {
  const counted = LOCALES.flatMap((l) => [`/${l}`, `/${l}/pricing`, `/${l}/studios`]);

  it('counts exactly the three public pages in every language', () => {
    for (const path of counted) expect(isCountedPath(path), path).toBe(true);
  });

  it('denies every other page of the app', () => {
    const paths = appPaths();
    // Guards the walk itself: it must have found the public pages and the cabinet.
    expect(paths).toEqual(expect.arrayContaining([...counted, '/login', '/app/w/abc/guests']));
    const others = paths.filter((path) => !counted.includes(path));
    expect(others.length).toBeGreaterThan(40);
    for (const path of others) expect(isCountedPath(path), path).toBe(false);
  });

  it.each([
    '/',
    '/uk/',
    '/uk/pricing/',
    '/UK',
    '/uk/Pricing',
    '/u%6B',
    '/uk/pricing%2F',
    '/uk%2Fpricing',
    '//uk',
    '/uk/pricing/x',
    '/de/pricing',
    '/uk/legal',
    '/uk/privacy',
    '',
  ])('denies the look-alike %s', (path) => {
    expect(isCountedPath(path)).toBe(false);
  });
});

describe('campaign values', () => {
  it.each([
    '',
    '?utm_source=instagram&utm_medium=social&utm_campaign=spring-2027',
    '?utm_source=fb.ads&utm_content=a_b',
    '?ref=newsletter',
    '?ref=',
    '?other=Anything%20At%20All',
  ])('counts the label %s', (search) => {
    expect(campaignOk(search)).toBe(true);
  });

  it.each([
    '?ref=V1StGXR8_Z5jdHi6B-myT',
    '?ref=3f2a9c1e-7b44-4d0a-9e61-2c8f1a6b7d90',
    '?utm_campaign=Spring',
    '?utm_source=ivan.petrenko%40mail.com',
    '?utm_term=order12345',
    '?utm_content=aaaaaaaaaaaaa',
    '?utm_campaign=a-b-c-d-e',
    '?utm_medium=1abc',
    '?ref=ok&ref=Not-Ok',
    '?utm_source=ok&utm_source=abc123456',
    '?ref=%D0%BC%D0%B0%D1%80%D1%96%D1%8F',
  ])('refuses the token or name %s', (search) => {
    expect(campaignOk(search)).toBe(false);
  });
});

describe('request check', () => {
  const allowed = {
    key: KEY,
    host: 'wedding.example',
    origin: ORIGIN,
    pathname: '/uk/pricing',
    dnt: null,
    gpc: null,
  };

  it('allows our public host on a counted page', () => {
    expect(counterAllowed(allowed)).toBe(true);
    expect(counterAllowed({ ...allowed, host: 'Wedding.Example:443' })).toBe(true);
    expect(counterAllowed({ ...allowed, dnt: '0' })).toBe(true);
  });

  it.each([
    { key: undefined },
    { host: null },
    { host: 'studio.wedding.example' },
    { host: 'wedding.example.evil.test' },
    { host: '203.0.113.9' },
    { host: 'bad host' },
    { pathname: '/login' },
    { pathname: '/uk/pricing/' },
    { dnt: '1' },
    { gpc: '1' },
    { origin: 'not a url' },
  ])('refuses %j', (change) => {
    expect(counterAllowed({ ...allowed, ...change })).toBe(false);
  });
});

/* ---------- loader, driven with fakes of the window and the document ---------- */

type FakeScript = CounterScript & { removed: boolean; load(): void };

function fakeBrowser(
  url: string,
  options: { entry?: string | null; gpc?: boolean; dnt?: string } = {},
) {
  const timers: (() => void)[] = [];
  const scripts: FakeScript[] = [];
  const calls: string[] = [];
  const parsed = new URL(url);
  const entry = options.entry === undefined ? url : options.entry;
  const win: CounterWindow = {
    location: { pathname: parsed.pathname, search: parsed.search, hash: parsed.hash },
    navigator: { doNotTrack: options.dnt ?? null, globalPrivacyControl: options.gpc ?? false },
    performance: { getEntriesByType: () => (entry ? [{ name: entry }] : []) },
    setTimeout: (handler) => timers.push(handler),
  };
  const instance = (): Metrilark => ({
    pageview: () => calls.push(`pageview ${win.location.pathname}${win.location.search}`),
    flush: () => calls.push('flush'),
    destroy: () => calls.push('destroy'),
  });
  const doc: CounterDocument = {
    createElement: () => {
      const listeners: (() => void)[] = [];
      const script: FakeScript = {
        src: '',
        integrity: '',
        crossOrigin: null,
        async: false,
        dataset: {},
        removed: false,
        addEventListener: (_type, listener) => listeners.push(listener),
        removeAttribute: (name) => {
          if (name === 'data-project') delete script.dataset.project;
        },
        remove: () => {
          script.removed = true;
        },
        // What the real script does: starts only with a project and no running counter.
        load: () => {
          if (script.dataset.project && !win.metrilark) win.metrilark = instance();
          for (const listener of listeners) listener();
        },
      };
      scripts.push(script);
      return script;
    },
    head: { appendChild: () => undefined },
  };
  const go = (next: string) => {
    const target = new URL(next, url);
    Object.assign(win.location, { pathname: target.pathname, search: target.search, hash: '' });
  };
  const runTimers = () => {
    while (timers.length) timers.shift()!();
  };
  return { win, doc, scripts, calls, go, runTimers };
}

const mount = (browser: ReturnType<typeof fakeBrowser>) =>
  mountCounter(browser.win, browser.doc, { key: KEY, nonce: 'n0nce' });

const added = (browser: ReturnType<typeof fakeBrowser>) => {
  const [script] = browser.scripts;
  if (!script) throw new Error('no script was added');
  return script;
};

describe('counter loader', () => {
  it('adds one pinned, nonced script and counts the page once it loads', () => {
    const browser = fakeBrowser(`${ORIGIN}/uk?utm_source=instagram`);
    mount(browser);
    expect(browser.scripts).toHaveLength(1);
    const script = added(browser);
    expect(script).toMatchObject({
      src: METRILARK_SCRIPT,
      integrity: METRILARK_INTEGRITY,
      crossOrigin: 'anonymous',
      nonce: 'n0nce',
      dataset: { project: KEY, endpoint: METRILARK_ENDPOINT, mode: 'manual' },
    });
    expect(browser.calls).toEqual([]);
    script.load();
    expect(browser.calls).toEqual(['pageview /uk?utm_source=instagram', 'flush']);
  });

  it.each([
    ['a private page', `${ORIGIN}/login`, {}],
    ['a token in ref', `${ORIGIN}/uk?ref=V1StGXR8_Z5jdHi6B-myT`, {}],
    ['a name in a campaign', `${ORIGIN}/uk?utm_campaign=Olena`, {}],
    ['Do Not Track', `${ORIGIN}/uk`, { dnt: '1' }],
    ['Global Privacy Control', `${ORIGIN}/uk`, { gpc: true }],
    ['a document that began on a private page', `${ORIGIN}/uk`, { entry: `${ORIGIN}/app` }],
    ['no navigation entry', `${ORIGIN}/uk`, { entry: null }],
    ['diagnostics and a token in ref', `${ORIGIN}/uk?ref=V1StGXR8_Z5jdHi6B-myT#mlk_diag=x`, {}],
    ['diagnostics and GPC', `${ORIGIN}/uk#mlk_diag=x`, { gpc: true }],
  ])('adds no element at all on %s', (_name, url, options) => {
    const browser = fakeBrowser(url, options);
    const unmount = mount(browser);
    expect(browser.scripts).toHaveLength(0);
    unmount();
    browser.runTimers();
    expect(browser.calls).toEqual([]);
  });

  it('lets the diagnostics fragment count the page and sends no second page view', () => {
    const browser = fakeBrowser(`${ORIGIN}/uk#mlk_diag=check`);
    mount(browser);
    expect(browser.scripts).toHaveLength(1);
    added(browser).load();
    expect(browser.calls).toEqual([]);
  });

  it('removes a script that had not loaded yet and keeps it from starting', () => {
    const browser = fakeBrowser(`${ORIGIN}/uk`);
    const unmount = mount(browser);
    unmount();
    browser.runTimers();
    const script = added(browser);
    expect(script.removed).toBe(true);
    script.load();
    expect(browser.win.metrilark).toBeUndefined();
    expect(browser.calls).toEqual([]);
  });

  it('keeps the newer counter alive when a removed script loads late', () => {
    const browser = fakeBrowser(`${ORIGIN}/uk`);
    const leave = mount(browser);
    browser.go('/login');
    leave();
    browser.runTimers();
    browser.go('/uk/pricing');
    mount(browser);
    const [old, current] = browser.scripts;
    expect(old?.removed).toBe(true);
    expect(current?.removed).toBe(false);
    current!.load();
    const counter = browser.win.metrilark;
    old!.load();
    expect(browser.win.metrilark).toBe(counter);
    expect(browser.calls).toEqual(['pageview /uk/pricing', 'flush']);
  });

  it('stops a loaded counter on the way to a private page', () => {
    const browser = fakeBrowser(`${ORIGIN}/uk/pricing`);
    const unmount = mount(browser);
    added(browser).load();
    browser.go('/login');
    unmount();
    browser.runTimers();
    expect(browser.calls).toEqual(['pageview /uk/pricing', 'flush', 'destroy']);
    expect(browser.win.metrilark).toBeUndefined();
    expect(added(browser).removed).toBe(true);
  });

  it('counts once under the StrictMode double mount', () => {
    const browser = fakeBrowser(`${ORIGIN}/pl`);
    const first = mount(browser);
    first();
    mount(browser);
    browser.runTimers();
    expect(browser.scripts).toHaveLength(1);
    expect(added(browser).removed).toBe(false);
    added(browser).load();
    expect(browser.calls).toEqual(['pageview /pl', 'flush']);
  });

  it('counts once when remounted after the load', () => {
    const browser = fakeBrowser(`${ORIGIN}/pl`);
    const first = mount(browser);
    added(browser).load();
    first();
    mount(browser);
    browser.runTimers();
    expect(browser.calls).toEqual(['pageview /pl', 'flush']);
  });

  it('keeps one script from one public page to the next and counts each', () => {
    const browser = fakeBrowser(`${ORIGIN}/en`);
    const home = mount(browser);
    added(browser).load();
    browser.go('/en/pricing');
    home();
    const pricing = mount(browser);
    browser.runTimers();
    browser.go('/en');
    pricing();
    mount(browser);
    browser.runTimers();
    expect(browser.scripts).toHaveLength(1);
    expect(browser.calls).toEqual([
      'pageview /en',
      'flush',
      'pageview /en/pricing',
      'flush',
      'pageview /en',
      'flush',
    ]);
  });

  it('counts the page shown when a slow script finally loads', () => {
    const browser = fakeBrowser(`${ORIGIN}/en`);
    const home = mount(browser);
    browser.go('/en/studios');
    home();
    mount(browser);
    browser.runTimers();
    added(browser).load();
    expect(browser.calls).toEqual(['pageview /en/studios', 'flush']);
  });

  it('does not count when the page left the allow-list before the load', () => {
    const browser = fakeBrowser(`${ORIGIN}/en`);
    mount(browser);
    browser.go('/login');
    added(browser).load();
    expect(browser.calls).toEqual([]);
  });

  it('ignores a second call of the same cleanup', () => {
    const browser = fakeBrowser(`${ORIGIN}/en`);
    const first = mount(browser);
    mount(browser);
    first();
    first();
    browser.runTimers();
    expect(added(browser).removed).toBe(false);
  });
});
