import { tmpdir } from 'node:os';
import { getBrand, type Brand } from '@wp/config/brand';
import { getFeatures, type Features } from '@wp/config/features';
import { LEGAL_DOCUMENTS, type LegalDocuments } from '@wp/config/legal';
import { fromRoot } from '@wp/config/paths';
import * as runtime from '@wp/config/runtime';
import { legalDocumentsSchema } from '@wp/core/contracts/legal-documents';
import { parseKeyring, type Keyring } from '@wp/core/tokens';
import { z } from 'zod';
import { parseSender } from '../providers/mail/sender.js';

const blank = (value: unknown) => (value === '' ? undefined : value);
const optional = z.preprocess(blank, z.string().optional());
const withDefault = (fallback: string) => z.preprocess(blank, z.string().default(fallback));
const choice = <const T extends [string, ...string[]]>(values: T, fallback: T[number]) =>
  z.preprocess(blank, z.enum(values).default(fallback as never));
const flag = z.preprocess(blank, z.enum(['true', 'false', '1', '0']).optional());

const schema = z.object({
  NODE_ENV: choice(['development', 'test', 'production'], 'development'),
  DEPLOY_TARGET: z.preprocess(blank, z.enum(['production', 'test']).optional()),
  LOG_LEVEL: choice(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'], 'info'),
  APP_SECRET: optional,
  INVITE_TOKEN_SECRET: optional,
  INTERNAL_API_SECRET: optional,
  WEB_ORIGIN: optional,
  EXTRA_ORIGINS: optional,
  COOKIE_SECURE: flag,
  ALLOW_FAKE_PROVIDERS: flag,
  DATABASE_URL: optional,
  REDIS_URL: optional,

  STORAGE_DRIVER: choice(['fs', 's3'], 'fs'),
  ALLOW_LOCAL_STORAGE: flag,
  STORAGE_DIR: withDefault('var/storage'),
  S3_ENDPOINT: optional,
  S3_REGION: withDefault('us-east-1'),
  S3_BUCKET: withDefault('wedding'),
  S3_ACCESS_KEY_ID: optional,
  S3_SECRET_ACCESS_KEY: optional,
  S3_FORCE_PATH_STYLE: flag,

  MAIL_DRIVER: choice(['file', 'smtp', 'brevo'], 'file'),
  MAIL_DIR: withDefault('var/mail'),
  SMTP_URL: optional,
  BREVO_API_KEY: z.preprocess(blank, z.string().trim().optional()),
  MAIL_RATE_PER_SECOND: z.preprocess(blank, z.coerce.number().int().min(1).default(4)),

  LLM_DRIVER: choice(['fake', 'http'], 'fake'),
  LLM_API_FORMAT: choice(['messages', 'chat_completions'], 'messages'),
  LLM_BASE_URL: optional,
  LLM_API_KEY: optional,
  LLM_MODEL: optional,
  LLM_EXTRA_HEADERS: optional,
  LLM_EXTRA_BODY: optional,

  IMAGE_DRIVER: choice(['fake', 'fal'], 'fake'),
  FAL_KEY: optional,
  FAL_MODEL: withDefault('fal-ai/flux/schnell'),

  PAYMENTS_DRIVER: choice(['fake', 'creem', 'off'], 'fake'),
  FAKE_PAYMENTS_SECRET: optional,
  CREEM_API_KEY: optional,
  CREEM_WEBHOOK_SECRET: optional,
  CREEM_API_BASE: optional,

  SENTRY_DSN: optional,
  REPORT_STATE_DIR: optional,
  // Whole milliseconds as written, so neither 1e3 nor 0x10 nor 2.5 passes for a number.
  SLOW_QUERY_MS: z
    .preprocess(blank, z.string().default('500'))
    .pipe(z.string().regex(/^(0|[1-9]\d{0,5})$/))
    .transform(Number)
    .pipe(z.number().max(600_000)),
});

export type RawEnv = z.infer<typeof schema>;

export interface AppConfig {
  env: RawEnv['NODE_ENV'];
  isProduction: boolean;
  logLevel: RawEnv['LOG_LEVEL'];
  brand: Brand;
  features: Features;
  legalDocuments: LegalDocuments | null;
  webOrigin: string;
  extraOrigins: string[];
  apiPort: number;
  cookieSecure: boolean;
  appSecret: string;
  inviteKeyring: Keyring;
  internalApiSecret: string;
  databaseUrl: string;
  redisUrl: string;
  storage:
    | { driver: 'fs'; dir: string }
    | {
        driver: 's3';
        endpoint?: string;
        region: string;
        bucket: string;
        accessKeyId: string;
        secretAccessKey: string;
        forcePathStyle: boolean;
      };
  mail:
    | { driver: 'file'; dir: string }
    | { driver: 'smtp'; url: string }
    | { driver: 'brevo'; apiKey: string };
  /** Queued mail per second, kept under the provider's cap. */
  mailRatePerSecond: number;
  llm:
    | { driver: 'fake' }
    | {
        driver: 'http';
        format: 'messages' | 'chat_completions';
        baseUrl: string;
        apiKey: string;
        model: string;
        extraHeaders: Record<string, string>;
        extraBody: Record<string, unknown>;
      };
  image: { driver: 'fake' } | { driver: 'fal'; apiKey: string; model: string };
  payments:
    | { driver: 'off' }
    | { driver: 'fake'; webhookSecret: string }
    | { driver: 'creem'; apiKey: string; webhookSecret: string; apiBase: string };
  sentryDsn?: string;
  /** Where the error report cap keeps its counts; a missing or unwritable one only logs. */
  reportStateDir: string;
  /** Queries at least this long are logged; 0 turns the log off. */
  slowQueryMs: number;
}

/** Fixed values for local development and tests only; production refuses to start on them. */
const DEV_SECRETS = {
  APP_SECRET: 'dev-only-app-secret-not-for-production',
  INVITE_TOKEN_SECRET: 'dev-only-invite-secret-not-for-production',
  INTERNAL_API_SECRET: runtime.DEV_INTERNAL_API_SECRET,
};

const DEV_VALUES = new Set<string>([
  ...Object.values(DEV_SECRETS),
  'dev-only-fake-payments-secret',
]);

function secretProblem(value: string): string | null {
  if (DEV_VALUES.has(value)) return 'must not be a public development value';
  return value.length < 32 ? 'must be at least 32 characters' : null;
}

export class ConfigError extends Error {
  constructor(readonly problems: string[]) {
    super(`Invalid configuration:\n- ${problems.join('\n- ')}`);
    this.name = 'ConfigError';
  }
}

// A production build also runs on the stand. Only the live deployment needs these
// settings explicitly, before provider and brand defaults can fill in missing values.
function checkDeployment(source: NodeJS.ProcessEnv, features: Features, problems: string[]) {
  if (source.NODE_ENV !== 'production') problems.push('NODE_ENV');
  if (source.ALLOW_FAKE_PROVIDERS !== undefined) problems.push('ALLOW_FAKE_PROVIDERS');
  if (source.PAYMENTS_DRIVER !== 'off' && source.PAYMENTS_DRIVER !== 'creem') {
    problems.push('PAYMENTS_DRIVER');
  }
  if (source.MAIL_DRIVER !== 'brevo') problems.push('MAIL_DRIVER');
  if (!z.email().safeParse(source.SUPPORT_EMAIL).success) problems.push('SUPPORT_EMAIL');
  if (!source.MAIL_FROM) problems.push('MAIL_FROM');
  if (!source.STORAGE_DRIVER) problems.push('STORAGE_DRIVER');
  if (source.STORAGE_DRIVER === 'fs' && source.ALLOW_LOCAL_STORAGE !== 'true') {
    problems.push('ALLOW_LOCAL_STORAGE');
  }
  if (source.STORAGE_DRIVER === 's3' && !source.S3_BUCKET?.trim()) problems.push('S3_BUCKET');
  if (source.COOKIE_SECURE === 'false' || source.COOKIE_SECURE === '0') {
    problems.push('COOKIE_SECURE');
  }
  try {
    runtime.slot(source);
  } catch {
    problems.push('WP_SLOT');
  }
  if (features.aiAssistant) {
    if (source.LLM_DRIVER !== 'http') problems.push('LLM_DRIVER');
    if (source.IMAGE_DRIVER !== 'fal') problems.push('IMAGE_DRIVER');
  }
}

const CREEM_BASE = /^https:\/\/(test-)?api\.creem\.io\/v1\/?$/;

/**
 * In production the address decides between test and live money, and the key has to be of the
 * same kind. The test stand takes test money only and the live server live money only, so test
 * cards never buy real plans. Messages name the variables only, never the key.
 */
function checkCreemMode(
  apiBase: string,
  apiKey: string,
  target: RawEnv['DEPLOY_TARGET'],
  report: (name: keyof RawEnv, reason: string) => void,
) {
  const base = CREEM_BASE.exec(apiBase);
  if (!base) {
    report('CREEM_API_BASE', 'must be https://api.creem.io/v1 or https://test-api.creem.io/v1');
    return;
  }
  const testBase = base[1] !== undefined;
  if (target === 'test' && !testBase) {
    report('CREEM_API_BASE', 'must be https://test-api.creem.io/v1 on the test stand');
    return;
  }
  if (target === 'production' && testBase) {
    report('CREEM_API_BASE', 'must be https://api.creem.io/v1 with DEPLOY_TARGET=production');
    return;
  }
  if (!apiKey) return;
  if (apiKey.startsWith('creem_test_') !== testBase) {
    report(
      'CREEM_API_KEY',
      testBase
        ? 'must be a creem_test_ key with the test CREEM_API_BASE'
        : 'must be a live key, not creem_test_, with the live CREEM_API_BASE',
    );
  }
}

function webOrigin(source: NodeJS.ProcessEnv, strict: boolean): string {
  const raw = runtime.webOrigin(source);
  // The URL constructor's error would include the entire input.
  const url = URL.parse(raw);
  if (!url || (strict && !/^https:\/\/[^\s/?#@\\]+\/?$/i.test(raw))) {
    throw new ConfigError(['WEB_ORIGIN']);
  }
  return url.origin;
}

export function loadConfig(
  source: NodeJS.ProcessEnv = process.env,
  documents: unknown = LEGAL_DOCUMENTS,
): AppConfig {
  const parsed = schema.safeParse(source);
  if (!parsed.success) {
    throw new ConfigError(parsed.error.issues.map((i) => i.path.join('.')));
  }
  const env = parsed.data;
  const strict = env.DEPLOY_TARGET === 'production';
  const production = env.NODE_ENV === 'production';
  const problems: string[] = [];
  const report = (name: keyof RawEnv, reason: string) => {
    problems.push(strict ? name : `${name} ${reason}`);
  };
  const need = (name: keyof RawEnv, reason: string): string => {
    const value = env[name];
    if (typeof value === 'string' && value && (!strict || value.trim())) return value;
    report(name, `is required ${reason}`);
    return '';
  };
  const secret = (name: keyof typeof DEV_SECRETS): string => {
    const value = env[name];
    if (!production) return value ?? DEV_SECRETS[name];
    if (!value) {
      report(name, 'is required in production');
      return '';
    }
    // The invite secret is a keyring; its entries are checked one by one after parsing.
    const problem = name === 'INVITE_TOKEN_SECRET' ? null : secretProblem(value);
    if (problem) report(name, problem);
    return value;
  };
  const json = (name: 'LLM_EXTRA_HEADERS' | 'LLM_EXTRA_BODY'): Record<string, never> => {
    if (!env[name]) return {};
    try {
      return JSON.parse(env[name]) as Record<string, never>;
    } catch {
      report(name, 'must be a JSON object');
      return {};
    }
  };

  const appSecret = secret('APP_SECRET');
  const inviteSecret = secret('INVITE_TOKEN_SECRET');
  const internalApiSecret = secret('INTERNAL_API_SECRET');
  if (production) {
    for (const name of ['WEB_ORIGIN', 'DATABASE_URL', 'REDIS_URL'] as const) {
      need(name, 'in production');
    }
    const fakesAllowed = env.ALLOW_FAKE_PROVIDERS === 'true' || env.ALLOW_FAKE_PROVIDERS === '1';
    if (!strict && !fakesAllowed) {
      // The local implementations would hand out paid plans and silently swallow mail.
      if (env.PAYMENTS_DRIVER === 'fake') problems.push('PAYMENTS_DRIVER=fake in production');
      if (env.MAIL_DRIVER === 'file') problems.push('MAIL_DRIVER=file in production');
    }
    // Anyone who knows the signing secret can grant themselves a paid plan.
    const fakeSecretProblem = secretProblem(env.FAKE_PAYMENTS_SECRET ?? '');
    if (!strict && env.PAYMENTS_DRIVER === 'fake' && fakeSecretProblem) {
      problems.push(`FAKE_PAYMENTS_SECRET ${fakeSecretProblem} in production`);
    }
  }

  let inviteKeyring: Keyring = { currentVersion: 1, keys: new Map() };
  try {
    if (inviteSecret) inviteKeyring = parseKeyring(inviteSecret);
  } catch (error) {
    problems.push(
      strict ? 'INVITE_TOKEN_SECRET' : `INVITE_TOKEN_SECRET: ${(error as Error).message}`,
    );
  }
  if (production) {
    for (const [version, key] of inviteKeyring.keys) {
      const problem = secretProblem(key);
      if (problem) report('INVITE_TOKEN_SECRET', `key ${version} ${problem}`);
    }
  }

  const storage: AppConfig['storage'] =
    env.STORAGE_DRIVER === 's3'
      ? {
          driver: 's3',
          endpoint: env.S3_ENDPOINT,
          region: env.S3_REGION,
          bucket: env.S3_BUCKET,
          accessKeyId: need('S3_ACCESS_KEY_ID', 'with STORAGE_DRIVER=s3'),
          secretAccessKey: need('S3_SECRET_ACCESS_KEY', 'with STORAGE_DRIVER=s3'),
          forcePathStyle: env.S3_FORCE_PATH_STYLE !== 'false',
        }
      : { driver: 'fs', dir: fromRoot(env.STORAGE_DIR) };

  const mail: AppConfig['mail'] =
    env.MAIL_DRIVER === 'smtp'
      ? { driver: 'smtp', url: need('SMTP_URL', 'with MAIL_DRIVER=smtp') }
      : env.MAIL_DRIVER === 'brevo'
        ? { driver: 'brevo', apiKey: need('BREVO_API_KEY', 'with MAIL_DRIVER=brevo') }
        : { driver: 'file', dir: fromRoot(env.MAIL_DIR) };

  const llm: AppConfig['llm'] =
    env.LLM_DRIVER === 'http'
      ? {
          driver: 'http',
          format: env.LLM_API_FORMAT,
          baseUrl: need('LLM_BASE_URL', 'with LLM_DRIVER=http'),
          apiKey: need('LLM_API_KEY', 'with LLM_DRIVER=http'),
          model: need('LLM_MODEL', 'with LLM_DRIVER=http'),
          extraHeaders: json('LLM_EXTRA_HEADERS'),
          extraBody: json('LLM_EXTRA_BODY'),
        }
      : { driver: 'fake' };

  const image: AppConfig['image'] =
    env.IMAGE_DRIVER === 'fal'
      ? { driver: 'fal', apiKey: need('FAL_KEY', 'with IMAGE_DRIVER=fal'), model: env.FAL_MODEL }
      : { driver: 'fake' };

  const payments: AppConfig['payments'] =
    env.PAYMENTS_DRIVER === 'creem'
      ? {
          driver: 'creem',
          apiKey: need('CREEM_API_KEY', 'with PAYMENTS_DRIVER=creem'),
          webhookSecret: need('CREEM_WEBHOOK_SECRET', 'with PAYMENTS_DRIVER=creem'),
          // Outside production the test mode is the safe guess; in production it would take
          // test cards for real plans, so there the address has to be said.
          apiBase: production
            ? need('CREEM_API_BASE', 'with PAYMENTS_DRIVER=creem')
            : (env.CREEM_API_BASE ?? 'https://test-api.creem.io/v1'),
        }
      : env.PAYMENTS_DRIVER === 'fake'
        ? {
            driver: 'fake',
            webhookSecret: env.FAKE_PAYMENTS_SECRET ?? 'dev-only-fake-payments-secret',
          }
        : { driver: 'off' };
  if (production && payments.driver === 'creem' && payments.apiBase) {
    checkCreemMode(payments.apiBase, payments.apiKey, env.DEPLOY_TARGET, report);
  }

  let features = {} as Features;
  try {
    features = getFeatures(source);
  } catch (error) {
    const message = (error as Error).message;
    if (strict) problems.push(...(message.match(/FEATURE_[A-Z_]+/g) ?? ['FEATURE_*']));
    else problems.push(message);
  }

  let legalDocuments: LegalDocuments | null = null;
  if (features.legalDocuments) {
    const result = legalDocumentsSchema.safeParse(documents);
    if (result.success) legalDocuments = result.data;
    else {
      problems.push(
        'FEATURE_LEGAL_DOCUMENTS requires valid LEGAL_DOCUMENTS in config/legal.ts for every locale (non-empty versions and HTTPS URLs without queries or credentials)',
      );
    }
  }

  if (strict) checkDeployment(source, features, problems);
  const brand = getBrand(source);
  if (mail.driver === 'brevo') {
    try {
      parseSender(brand.mailFrom);
    } catch {
      const setting =
        !source.MAIL_FROM?.includes('<') && [...brand.name].length > 70
          ? 'BRAND_NAME'
          : 'MAIL_FROM';
      if (!problems.includes(setting)) problems.push(setting);
    }
  }
  if (problems.length > 0) throw new ConfigError(problems);

  return {
    env: env.NODE_ENV,
    isProduction: production,
    logLevel: env.LOG_LEVEL,
    brand,
    features,
    legalDocuments,
    webOrigin: webOrigin(source, strict),
    extraOrigins: (env.EXTRA_ORIGINS ?? '')
      .split(',')
      .map((o) => o.trim())
      .filter(Boolean),
    apiPort: runtime.apiPort(source),
    cookieSecure: env.COOKIE_SECURE
      ? env.COOKIE_SECURE === 'true' || env.COOKIE_SECURE === '1'
      : production,
    appSecret,
    inviteKeyring,
    internalApiSecret,
    databaseUrl: runtime.databaseUrl(source),
    redisUrl: runtime.redisUrl(source),
    storage,
    mail,
    mailRatePerSecond: env.MAIL_RATE_PER_SECOND,
    llm,
    image,
    payments,
    sentryDsn: env.SENTRY_DSN,
    // The same rule as the web server's, so both find their files in one place.
    reportStateDir: runtime.reportStateDir(
      { NODE_ENV: env.NODE_ENV, REPORT_STATE_DIR: env.REPORT_STATE_DIR },
      tmpdir(),
      process.pid,
    ),
    slowQueryMs: env.SLOW_QUERY_MS,
  };
}
