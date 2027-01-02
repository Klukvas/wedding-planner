import { mkdtemp, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Type } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import type { LegalDocuments } from '@wp/config/legal';
import { testDatabaseUrl, testRedisUrl } from '@wp/config/runtime';
import type { Db } from '@wp/db';
import type { Redis } from 'ioredis';
import { expect } from 'vitest';
import { AppModule } from '../../src/app.module.js';
import { configureApp } from '../../src/bootstrap.js';
import { createLogger } from '../../src/common/logger.js';
import { loadConfig, type AppConfig } from '../../src/config/env.js';
import { Queues } from '../../src/infra/queues.js';
import { DB, REDIS } from '../../src/infra/tokens.js';
import { readFileMail, type StoredMail } from '../../src/providers/mail/file.js';

export interface TestApp {
  app: NestExpressApplication;
  url: string;
  config: AppConfig;
  db: Db;
  redis: Redis;
  mailDir: string;
  client(options?: ClientOptions): Client;
  /** Waits until a message to the address arrives through the queue. */
  mailTo(address: string, count?: number): Promise<StoredMail[]>;
  close(): Promise<void>;
}

export interface TestAppOptions {
  env?: Record<string, string>;
  legalDocuments?: LegalDocuments;
  controllers?: Type[];
  log?: (line: string) => void;
}

export async function startTestApp(options: TestAppOptions = {}): Promise<TestApp> {
  const root = await mkdtemp(join(tmpdir(), 'wp-api-'));
  const mailDir = join(root, 'mail');
  const config = loadConfig(
    {
      NODE_ENV: 'test',
      LOG_LEVEL: process.env.TEST_LOG_LEVEL ?? 'silent',
      DATABASE_URL: testDatabaseUrl(),
      REDIS_URL: testRedisUrl(),
      MAIL_DIR: mailDir,
      // Every test couple gets a mail at registration; the limiter has its own test.
      MAIL_RATE_PER_SECOND: '500',
      STORAGE_DIR: join(root, 'storage'),
      // Off unless a test asks for it: a busy test machine makes ordinary queries slow.
      SLOW_QUERY_MS: '0',
      ...options.env,
    },
    options.legalDocuments,
  );
  const logger = createLogger(config.logLevel, options.log ? { write: options.log } : undefined);
  const module = await Test.createTestingModule({
    imports: [AppModule.forRoot(config, logger)],
    controllers: options.controllers ?? [],
  }).compile();
  const app = module.createNestApplication<NestExpressApplication>({ rawBody: true });
  configureApp(app, config, logger);

  const db = app.get<Db>(DB);
  const redis = app.get<Redis>(REDIS);
  await resetState(db, redis);
  await app.listen(0, '127.0.0.1');
  await app.get(Queues).startWorkers();
  const url = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`;

  return {
    app,
    url,
    config,
    db,
    redis,
    mailDir,
    client: (clientOptions) => new Client(url, config, clientOptions),
    async mailTo(address, count = 1) {
      for (let tries = 0; tries < 200; tries += 1) {
        const mail = await readFileMail(mailDir, address);
        if (mail.length >= count) return mail;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      throw new Error(`No mail for ${address}`);
    },
    async close() {
      await app.close();
      await rm(root, { recursive: true, force: true });
    },
  };
}

async function resetState(db: Db, redis: Redis): Promise<void> {
  const tables = await db.$queryRaw<{ tablename: string }[]>`
    SELECT tablename FROM pg_tables
    WHERE schemaname = 'public' AND tablename NOT IN ('Plan', 'PlanPrice', '_prisma_migrations')`;
  const list = tables.map((t) => `"${t.tablename}"`).join(', ');
  await db.$executeRawUnsafe(`TRUNCATE ${list} RESTART IDENTITY CASCADE`);
  await redis.flushdb();
}

export interface ClientOptions {
  origin?: string | null;
  /** Browser address as the web server would report it. */
  ip?: string;
}

export interface Reply<T = unknown> {
  status: number;
  body: T;
  headers: Headers;
}

/** A browser-like caller: keeps cookies, sends Origin and the CSRF token. */
export class Client {
  readonly cookies = new Map<string, string>();
  csrf: string | undefined;

  constructor(
    private readonly url: string,
    private readonly config: AppConfig,
    private readonly options: ClientOptions = {},
  ) {}

  async request<T = unknown>(
    method: string,
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ): Promise<Reply<T>> {
    const origin = this.options.origin === undefined ? this.config.webOrigin : this.options.origin;
    const response = await fetch(`${this.url}/api/v1${path}`, {
      method,
      headers: {
        ...(origin ? { origin } : {}),
        ...(this.csrf ? { 'x-csrf-token': this.csrf } : {}),
        ...(this.options.ip
          ? { 'x-wp-internal': this.config.internalApiSecret, 'x-wp-client-ip': this.options.ip }
          : {}),
        ...(this.cookies.size
          ? { cookie: [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ') }
          : {}),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...headers,
      },
      body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
    });
    for (const line of response.headers.getSetCookie()) {
      const [pair] = line.split(';');
      const index = pair!.indexOf('=');
      const name = pair!.slice(0, index);
      const value = pair!.slice(index + 1);
      if (value) this.cookies.set(name, value);
      else this.cookies.delete(name);
    }
    const text = await response.text();
    return {
      status: response.status,
      body: (text ? JSON.parse(text) : undefined) as T,
      headers: response.headers,
    };
  }

  get = <T = unknown>(path: string) => this.request<T>('GET', path);
  post = <T = unknown>(path: string, body?: unknown) => this.request<T>('POST', path, body);
  patch = <T = unknown>(path: string, body?: unknown) => this.request<T>('PATCH', path, body);

  async register(email: string, password = 'correct-horse-battery') {
    const reply = await this.post<{ csrfToken: string; user: { id: string } }>('/auth/register', {
      email,
      password,
      name: 'Test Person',
      locale: 'uk',
    });
    expect(reply.status).toBe(201);
    this.csrf = reply.body.csrfToken;
    return reply.body.user.id;
  }
}

export const errorCode = (reply: Reply) =>
  (reply.body as { error?: { code: string } })?.error?.code;

export const weddingInput = {
  partner1Name: 'Олена',
  partner2Name: 'Тарас',
  date: '2030-06-15',
  city: 'Львів',
  timezone: 'Europe/Kyiv',
  currency: 'UAH',
  locales: ['uk', 'en'],
  defaultLocale: 'uk',
};
