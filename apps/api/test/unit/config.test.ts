import { readFileSync } from 'node:fs';
import { fromRoot } from '@wp/config/paths';
import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from '../../src/config/env.js';

const production = {
  NODE_ENV: 'production',
  APP_SECRET: 'a'.repeat(32),
  INVITE_TOKEN_SECRET: 'b'.repeat(32),
  INTERNAL_API_SECRET: 'c'.repeat(32),
  WEB_ORIGIN: 'https://wedding.example',
  DATABASE_URL: 'postgresql://u:p@db:5432/wedding',
  REDIS_URL: 'redis://redis:6379/0',
  PAYMENTS_DRIVER: 'creem',
  CREEM_API_KEY: 'key',
  CREEM_WEBHOOK_SECRET: 'whsec',
  CREEM_API_BASE: 'https://api.creem.io/v1',
  MAIL_DRIVER: 'brevo',
  MAIL_FROM: 'from@wedding.example',
  BREVO_API_KEY: 'key',
};

const problems = (env: Record<string, string>): string[] => {
  try {
    loadConfig(env);
    return [];
  } catch (error) {
    return (error as ConfigError).problems;
  }
};

describe('configuration', () => {
  it('can turn production sales off without payment keys and back on by configuration', () => {
    const { CREEM_API_BASE, CREEM_API_KEY, CREEM_WEBHOOK_SECRET, ...env } = production;
    expect(loadConfig({ ...env, PAYMENTS_DRIVER: 'off' }).payments).toEqual({ driver: 'off' });
    expect(loadConfig(production).payments).toEqual({
      driver: 'creem',
      apiKey: CREEM_API_KEY,
      webhookSecret: CREEM_WEBHOOK_SECRET,
      apiBase: CREEM_API_BASE,
    });
    expect(loadConfig({ PAYMENTS_DRIVER: 'fake' }).payments.driver).toBe('fake');
  });

  it('never falls back to the test payment API in production', () => {
    const { CREEM_API_BASE: _unset, ...env } = production;
    expect(problems(env)).toEqual(['CREEM_API_BASE is required with PAYMENTS_DRIVER=creem']);
    expect(
      loadConfig({ PAYMENTS_DRIVER: 'creem', CREEM_API_KEY: 'k', CREEM_WEBHOOK_SECRET: 's' })
        .payments,
    ).toMatchObject({ apiBase: 'https://test-api.creem.io/v1' });
  });

  it('takes only the test Creem address on the test stand', () => {
    const stand = { ...production, DEPLOY_TARGET: 'test', CREEM_API_KEY: 'creem_test_key' };
    const test = 'https://test-api.creem.io/v1';
    expect(problems({ ...stand, CREEM_API_BASE: test })).toEqual([]);
    expect(problems({ ...stand, CREEM_API_BASE: 'https://api.creem.io/v1' })).toEqual([
      'CREEM_API_BASE must be https://test-api.creem.io/v1 on the test stand',
    ]);
    expect(
      problems({ ...stand, CREEM_API_BASE: 'https://api.creem.io/v1', CREEM_API_KEY: 'live' }),
    ).toEqual(['CREEM_API_BASE must be https://test-api.creem.io/v1 on the test stand']);
  });

  it('in production pairs the Creem address with a key of the same mode', () => {
    const key = 'creem_test_private-marker';
    const test = 'https://test-api.creem.io/v1';
    expect(problems({ ...production, CREEM_API_BASE: `${test}/`, CREEM_API_KEY: key })).toEqual([]);
    expect(problems({ ...production, CREEM_API_BASE: 'https://api.creem.io/v1/' })).toEqual([]);
    expect(problems({ ...production, CREEM_API_KEY: key })).toEqual([
      'CREEM_API_KEY must be a live key, not creem_test_, with the live CREEM_API_BASE',
    ]);
    expect(problems({ ...production, CREEM_API_BASE: test })).toEqual([
      'CREEM_API_KEY must be a creem_test_ key with the test CREEM_API_BASE',
    ]);
    for (const base of [
      'http://api.creem.io/v1',
      'https://api.creem.io/v2',
      'https://api.creem.io.example/v1',
      'http://127.0.0.1:9/v1',
    ]) {
      expect(problems({ ...production, CREEM_API_BASE: base, CREEM_API_KEY: key })).toEqual([
        'CREEM_API_BASE must be https://api.creem.io/v1 or https://test-api.creem.io/v1',
      ]);
    }
    const refused = (() => {
      try {
        loadConfig({ ...production, CREEM_API_KEY: key });
      } catch (error) {
        return error;
      }
    })();
    expect(refused).toBeInstanceOf(ConfigError);
    expect((refused as Error).message).not.toContain('private-marker');
    // Outside production any address works, so tests can point at a local stub.
    const { NODE_ENV: _env, ...development } = production;
    expect(
      loadConfig({ ...development, CREEM_API_BASE: 'http://127.0.0.1:9/v1', CREEM_API_KEY: key })
        .payments,
    ).toMatchObject({ driver: 'creem', apiBase: 'http://127.0.0.1:9/v1' });
  });

  it('starts with no variables at all, on local providers', () => {
    const config = loadConfig({});
    expect(config).toMatchObject({
      env: 'development',
      webOrigin: 'http://localhost:3000',
      apiPort: 4000,
      cookieSecure: false,
      storage: { driver: 'fs' },
      mail: { driver: 'file' },
      llm: { driver: 'fake' },
      image: { driver: 'fake' },
      payments: { driver: 'fake' },
    });
  });

  it('accepts a complete production environment with secure cookies', () => {
    expect(loadConfig(production).cookieSecure).toBe(true);
  });

  it('refuses production without secrets and origins', () => {
    const found = problems({ NODE_ENV: 'production' }).join('\n');
    for (const name of [
      'APP_SECRET',
      'INVITE_TOKEN_SECRET',
      'INTERNAL_API_SECRET',
      'WEB_ORIGIN',
      'DATABASE_URL',
      'REDIS_URL',
      'PAYMENTS_DRIVER',
      'MAIL_DRIVER',
    ]) {
      expect(found).toContain(name);
    }
  });

  it('refuses short secrets, and fake payments unless explicitly allowed', () => {
    expect(problems({ ...production, APP_SECRET: 'short' })).toHaveLength(1);
    expect(problems({ ...production, PAYMENTS_DRIVER: 'fake' })).toHaveLength(2);
    const rehearsal = { ...production, PAYMENTS_DRIVER: 'fake', ALLOW_FAKE_PROVIDERS: 'true' };
    expect(problems(rehearsal)).toEqual([
      'FAKE_PAYMENTS_SECRET must be at least 32 characters in production',
    ]);
    expect(problems({ ...rehearsal, FAKE_PAYMENTS_SECRET: 'f'.repeat(32) })).toEqual([]);
  });

  it('refuses the public development values and weak keyring entries', () => {
    for (const env of [
      { APP_SECRET: 'dev-only-app-secret-not-for-production' },
      { APP_SECRET: 'dev-only-internal-api-secret-not-for-production' },
      { INTERNAL_API_SECRET: 'dev-only-internal-api-secret-not-for-production' },
      { INVITE_TOKEN_SECRET: 'dev-only-invite-secret-not-for-production' },
      { INVITE_TOKEN_SECRET: `2:${'n'.repeat(32)},1:short` },
      { INVITE_TOKEN_SECRET: `2:${'n'.repeat(32)},1:dev-only-invite-secret-not-for-production` },
    ]) {
      expect(problems({ ...production, ...env }), JSON.stringify(env)).toHaveLength(1);
    }
    const rotated = { INVITE_TOKEN_SECRET: `2:${'n'.repeat(32)},1:${'o'.repeat(32)}` };
    expect(problems({ ...production, ...rotated })).toEqual([]);
  });

  it('fails startup on an unreadable feature flag', () => {
    expect(problems({ FEATURE_BUDGET: 'yes' })).toEqual([
      'FEATURE_BUDGET must be true, false, 1, 0, on or off',
    ]);
    expect(loadConfig({ FEATURE_BUDGET: 'false' }).features.budget).toBe(false);
  });

  it('requires the keys of a selected provider in every environment', () => {
    expect(problems({ MAIL_DRIVER: 'resend' })).toEqual(['MAIL_DRIVER']);
    expect(problems({ MAIL_DRIVER: 'brevo', MAIL_FROM: 'from@x.test' })).toEqual([
      'BREVO_API_KEY is required with MAIL_DRIVER=brevo',
    ]);
    expect(problems({ STORAGE_DRIVER: 's3' })).toHaveLength(2);
    expect(problems({ LLM_DRIVER: 'http' })).toHaveLength(3);
    expect(problems({ IMAGE_DRIVER: 'fal' })).toHaveLength(1);
    expect(problems({ PAYMENTS_DRIVER: 'creem' })).toHaveLength(2);
    expect(problems({ LLM_EXTRA_HEADERS: '{', LLM_DRIVER: 'http' })).toContain(
      'LLM_EXTRA_HEADERS must be a JSON object',
    );
  });

  it('has every variable it reads listed in .env.example, without secret values', () => {
    // Variable lines, whether commented out or not, with their trailing comment removed.
    const listed = readFileSync(fromRoot('.env.example'), 'utf8')
      .split('\n')
      .flatMap((line) => {
        const match = /^(?:# )?([A-Z][A-Z0-9_]+)=([^#]*)/.exec(line);
        return match ? [{ name: match[1]!, value: match[2]!.trim() }] : [];
      });
    const names = listed.map((entry) => entry.name);
    const schema = readFileSync(fromRoot('apps/api/src/config/env.ts'), 'utf8');
    const read = [...schema.matchAll(/^ {2}([A-Z][A-Z0-9_]+):/gm)].map(([, name]) => name!);
    expect(read.filter((name) => !names.includes(name))).toEqual([]);
    const filled = listed.filter(
      ({ name, value }) => /SECRET|API_KEY|_KEY$|KEY_ID|DSN|PASSWORD/.test(name) && value,
    );
    expect(filled).toEqual([]);
    // An uncommented empty line means "not set", never an empty setting.
    expect(loadConfig(Object.fromEntries(names.map((n) => [n, ''])))).toEqual(loadConfig({}));
  });
});
