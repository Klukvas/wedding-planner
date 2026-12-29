import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getBrand } from '@wp/config/brand';
import { fromRoot } from '@wp/config/paths';
import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from '../../src/config/env.js';

const live = {
  NODE_ENV: 'production',
  DEPLOY_TARGET: 'production',
  WEB_ORIGIN: 'https://wedding.example',
  DATABASE_URL: 'postgresql://db/wedding',
  REDIS_URL: 'redis://redis/0',
  APP_SECRET: 'a'.repeat(32),
  INVITE_TOKEN_SECRET: 'b'.repeat(32),
  INTERNAL_API_SECRET: 'c'.repeat(32),
  PAYMENTS_DRIVER: 'off',
  SUPPORT_EMAIL: 'help@wedding.example',
  MAIL_FROM: 'Mirtelia <mail@wedding.example>',
  MAIL_DRIVER: 'brevo',
  BREVO_API_KEY: 'mail',
  STORAGE_DRIVER: 's3',
  S3_BUCKET: 'photos',
  S3_ACCESS_KEY_ID: 'access',
  S3_SECRET_ACCESS_KEY: 'storage',
  FEATURE_AI_ASSISTANT: 'off',
};

function refused(overrides: NodeJS.ProcessEnv, name: string) {
  try {
    loadConfig({ ...live, ...overrides });
  } catch (error) {
    expect(error).toBeInstanceOf(ConfigError);
    expect((error as ConfigError).problems).toContain(name);
    expect((error as ConfigError).message).not.toContain('private-marker');
    return;
  }
  throw new Error(`Accepted invalid ${name}`);
}

describe('the production deployment', () => {
  it.each(['mail@wedding.example', live.MAIL_FROM])(
    'reads the same sender in Compose, shell and the app (%s)',
    (sender) => {
      const dir = mkdtempSync(join(tmpdir(), 'wp-sender-'));
      try {
        const file = join(dir, 'settings');
        const env = {
          PATH: process.env.PATH,
          HOME: process.env.HOME,
          ENV_FILE: file,
          MAIL_FROM: 'inherited@wrong.example',
          COMPOSE_EXTRA_FILE: 'docker-compose.test.yml',
        };
        const settings = {
          ...live,
          COMPOSE_PROJECT_NAME: 'wedding-prod',
          POSTGRES_PASSWORD: 'unused',
          SITE_ADDRESS: 'wedding.example',
          MAIL_FROM: sender.includes(' ') ? `"${sender}"` : sender,
        };
        writeFileSync(
          file,
          Object.entries(settings)
            .map(([k, v]) => k + '=' + v)
            .join('\n') + '\n',
        );
        const shell = (command: string) =>
          execFileSync(
            'bash',
            ['-ec', 'source "$1"; ' + command, 'bash', fromRoot('scripts/deploy/lib.sh')],
            { env, encoding: 'utf8' },
          );
        expect(shell('env_value MAIL_FROM')).toBe(sender);
        const config = shell('compose config --format json');
        const { services } = JSON.parse(config);
        // A bare address gets the brand name in front; a named sender is kept as written.
        const named = sender.includes('<') ? sender : `${getBrand({}).name} <${sender}>`;
        for (const service of ['api', 'worker', 'web']) {
          const values = services[service].environment;
          expect(values.MAIL_FROM).toBe(sender);
          if (service !== 'web') expect(loadConfig(values).brand.mailFrom).toBe(named);
        }
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
    // Bash and Docker Compose start here: a busy runner needs more than the default 5 seconds.
    30_000,
  );

  it('starts on Brevo and S3 without payment credentials or AI providers', () => {
    expect(loadConfig(live)).toMatchObject({
      isProduction: true,
      cookieSecure: true,
      payments: { driver: 'off' },
      storage: { driver: 's3' },
      mail: { driver: 'brevo' },
      features: { aiAssistant: false },
    });
  });

  it.each(['', 'false', '0', 'true', '1', 'private-marker'])(
    'refuses ALLOW_FAKE_PROVIDERS even when set to %j',
    (value) => refused({ ALLOW_FAKE_PROVIDERS: value }, 'ALLOW_FAKE_PROVIDERS'),
  );

  it.each([
    ['DEPLOY_TARGET', 'private-marker'],
    ['NODE_ENV', 'development'],
    ['WP_SLOT', 'private-marker'],
    ['FEATURE_AI_ASSISTANT', 'private-marker'],
    ['INVITE_TOKEN_SECRET', '123:private-marker'],
    ['PAYMENTS_DRIVER', 'fake'],
    ['PAYMENTS_DRIVER', undefined],
    ['MAIL_DRIVER', 'file'],
    ['MAIL_DRIVER', 'smtp'],
    ['MAIL_DRIVER', 'resend'],
    ['MAIL_DRIVER', undefined],
    ['MAIL_FROM', ''],
    ['MAIL_FROM', undefined],
    ['MAIL_FROM', 'private-marker'],
    ['BREVO_API_KEY', ''],
    ['SUPPORT_EMAIL', undefined],
    ['SUPPORT_EMAIL', ''],
    ['SUPPORT_EMAIL', 'private-marker'],
    ['STORAGE_DRIVER', undefined],
    ['STORAGE_DRIVER', ''],
    ['S3_BUCKET', ''],
    ['S3_ACCESS_KEY_ID', ''],
    ['S3_SECRET_ACCESS_KEY', ''],
    ['WEB_ORIGIN', 'https://private-marker@wedding.example'],
    ['WEB_ORIGIN', 'http://wedding.example'],
    ['WEB_ORIGIN', 'https://wedding.example/private-marker'],
    ['WEB_ORIGIN', 'https://[private-marker'],
    ['WEB_ORIGIN', 'https:private-marker'],
    ['COOKIE_SECURE', 'false'],
    ['COOKIE_SECURE', '0'],
  ] as const)('rejects invalid %s (%s) before startup', (name, value) => {
    refused({ [name]: value }, name);
  });

  it('checks the effective sender and names only the offending setting', () => {
    const address = 'mail@wedding.example';
    const brand = 'A'.repeat(70);
    for (const sender of [
      address,
      brand + ' <' + address + '>',
      '"' + brand + '" <' + address + '>',
    ]) {
      expect(
        loadConfig({ ...live, BRAND_NAME: brand, MAIL_FROM: sender, RESEND_API_KEY: 'ignored' })
          .mail.driver,
      ).toBe('brevo');
    }
    refused({ MAIL_FROM: address, BRAND_NAME: brand + 'a' }, 'BRAND_NAME');
    for (const name of [
      brand + 'a',
      '""',
      '"private-marker',
      'a@site.example, B',
      'A\nB',
      'A <b>',
    ]) {
      refused({ MAIL_FROM: name + ' <' + address + '>' }, 'MAIL_FROM');
    }
    refused({ BREVO_API_KEY: undefined, RESEND_API_KEY: 'private-marker' }, 'BREVO_API_KEY');
  });

  it('requires explicit local storage and its own permission for restore rehearsals', () => {
    const local = { STORAGE_DRIVER: 'fs', STORAGE_DIR: '/tmp/replay' };
    for (const value of [undefined, '', 'false', '1']) {
      refused({ ...local, ALLOW_LOCAL_STORAGE: value }, 'ALLOW_LOCAL_STORAGE');
    }
    refused({ STORAGE_DRIVER: undefined, ALLOW_LOCAL_STORAGE: 'true' }, 'STORAGE_DRIVER');
    expect(loadConfig({ ...live, ...local, ALLOW_LOCAL_STORAGE: 'true' }).storage).toEqual({
      driver: 'fs',
      dir: '/tmp/replay',
    });
  });

  it('requires both real AI providers when the assistant is enabled, including by default', () => {
    for (const value of [undefined, 'on']) {
      refused({ FEATURE_AI_ASSISTANT: value }, 'LLM_DRIVER');
      refused({ FEATURE_AI_ASSISTANT: value }, 'IMAGE_DRIVER');
    }
    const config = loadConfig({
      ...live,
      FEATURE_AI_ASSISTANT: 'true',
      LLM_DRIVER: 'http',
      LLM_API_KEY: 'key',
      LLM_BASE_URL: 'https://llm.example',
      LLM_MODEL: 'model',
      IMAGE_DRIVER: 'fal',
      FAL_KEY: 'key',
    });
    expect(config.features.aiAssistant).toBe(true);
  });

  it('can enable Creem by configuration alone', () => {
    const enabled = { ...live, PAYMENTS_DRIVER: 'creem' };
    refused(enabled, 'CREEM_API_BASE');
    expect(
      loadConfig({
        ...enabled,
        CREEM_API_BASE: 'https://api.creem.io/v1',
        CREEM_API_KEY: 'key',
        CREEM_WEBHOOK_SECRET: 'signature',
      }).payments.driver,
    ).toBe('creem');
    const keys = { CREEM_WEBHOOK_SECRET: 'signature', CREEM_API_KEY: 'creem_test_private-marker' };
    refused({ ...enabled, ...keys, CREEM_API_BASE: 'https://api.creem.io/v1' }, 'CREEM_API_KEY');
    refused({ ...enabled, ...keys, CREEM_API_BASE: 'https://pay.example/v1' }, 'CREEM_API_BASE');
    // The live server never takes test money, so test cards cannot buy real plans.
    refused(
      { ...enabled, ...keys, CREEM_API_BASE: 'https://test-api.creem.io/v1' },
      'CREEM_API_BASE',
    );
    refused(
      { ...enabled, ...keys, CREEM_API_BASE: 'https://test-api.creem.io/v1/' },
      'CREEM_API_BASE',
    );
    expect(
      loadConfig({
        ...enabled,
        ...keys,
        DEPLOY_TARGET: 'test',
        CREEM_API_BASE: 'https://test-api.creem.io/v1',
      }).payments.driver,
    ).toBe('creem');
  });

  it('keeps fake payments and Mailpit available to the test stand', () => {
    expect(
      loadConfig({
        ...live,
        DEPLOY_TARGET: 'test',
        STORAGE_DRIVER: undefined,
        ALLOW_FAKE_PROVIDERS: 'true',
        FAKE_PAYMENTS_SECRET: 'f'.repeat(32),
        PAYMENTS_DRIVER: 'fake',
        MAIL_DRIVER: 'smtp',
        BREVO_API_KEY: undefined,
        RESEND_API_KEY: '',
        SMTP_URL: 'smtp://mailpit:1025',
      }),
    ).toMatchObject({
      storage: { driver: 'fs' },
      payments: { driver: 'fake' },
      mail: { driver: 'smtp' },
    });
  });
});
