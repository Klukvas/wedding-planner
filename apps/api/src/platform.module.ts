import { Global, Module, type DynamicModule, type OnApplicationShutdown } from '@nestjs/common';
import { Inject, Injectable } from '@nestjs/common';
import { tmpdir } from 'node:os';
import { reportFallbackDir } from '@wp/config/runtime';
import type { ReportBudget } from '@wp/core/report-store';
import { createDb, type Db } from '@wp/db';
import type { Redis } from 'ioredis';
import { Cookies } from './access/cookies.js';
import { Csrf } from './access/csrf.js';
import { GuestSessions } from './access/guest-sessions.js';
import { Sessions } from './access/sessions.js';
import { WeddingAccessService } from './access/wedding-access.js';
import type { Logger } from './common/logger.js';
import type { AppConfig } from './config/env.js';
import { ActivityLog } from './infra/activity-log.js';
import { CronRegistry } from './infra/cron-registry.js';
import { JobRegistry } from './infra/job-registry.js';
import { NotificationLease } from './infra/notification-lease.js';
import { Plans } from './infra/plans.js';
import { Queues } from './infra/queues.js';
import { RateLimiter } from './infra/rate-limiter.js';
import { createRedis } from './infra/redis.js';
import { flushSlowQueries, withSlowQueryLog } from './infra/slow-queries.js';
import { CONFIG, DB, LOGGER, REDIS, REPORTER } from './infra/tokens.js';
import { Mailer } from './mail/mailer.js';
import { FakeImage } from './providers/image/fake.js';
import { FalImage } from './providers/image/fal.js';
import { IMAGE } from './providers/image/image.js';
import { FakeLlm } from './providers/llm/fake.js';
import { HttpLlm } from './providers/llm/http.js';
import { LLM } from './providers/llm/llm.js';
import { FileMail } from './providers/mail/file.js';
import { MAIL } from './providers/mail/mail.js';
import { BrevoMail } from './providers/mail/brevo.js';
import { BrevoReceipts } from './providers/mail/brevo-receipts.js';
import { SmtpMail } from './providers/mail/smtp.js';
import { CreemPayments } from './providers/payments/creem.js';
import { DisabledPayments } from './providers/payments/disabled.js';
import { FakePayments } from './providers/payments/fake.js';
import { PAYMENTS } from './providers/payments/payments.js';
import { createErrorReporter } from './providers/sentry.js';
import { FsStorage } from './providers/storage/fs.js';
import { S3Storage } from './providers/storage/s3.js';
import { STORAGE } from './providers/storage/storage.js';

@Injectable()
class Connections implements OnApplicationShutdown {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  // Runs after the queue workers have stopped (Nest shuts dependents down first).
  async onApplicationShutdown(): Promise<void> {
    flushSlowQueries(this.db);
    await this.db.$disconnect();
    this.redis.disconnect();
  }
}

const reporter = (budget: ReportBudget) => ({
  provide: REPORTER,
  inject: [CONFIG, LOGGER],
  useFactory: (config: AppConfig, logger: Logger) =>
    createErrorReporter(config.sentryDsn, config.env, {
      budget,
      directory: config.reportStateDir,
      fallbackDirectory: reportFallbackDir({ NODE_ENV: config.env }, tmpdir(), process.pid),
      logger,
    }),
});

const providers = [
  {
    provide: DB,
    inject: [CONFIG, LOGGER],
    useFactory: (config: AppConfig, logger: Logger) =>
      withSlowQueryLog(createDb({ url: config.databaseUrl }), logger, config.slowQueryMs),
  },
  {
    provide: REDIS,
    inject: [CONFIG, LOGGER],
    useFactory: (config: AppConfig, logger: Logger) => {
      const redis = createRedis(config.redisUrl, 'commands');
      redis.on('error', (error) => logger.error({ err: error }, 'Redis error'));
      return redis;
    },
  },
  {
    provide: STORAGE,
    inject: [CONFIG],
    useFactory: ({ storage, isProduction }: AppConfig) =>
      storage.driver === 's3'
        ? new S3Storage({ ...storage, createMissingBucket: !isProduction })
        : new FsStorage(storage.dir),
  },
  {
    provide: MAIL,
    inject: [CONFIG, DB],
    useFactory: ({ mail, brand }: AppConfig, db: Db) => {
      if (mail.driver === 'smtp') return new SmtpMail(mail.url, brand.mailFrom);
      if (mail.driver === 'brevo') {
        return new BrevoReceipts(db, new BrevoMail(mail.apiKey, brand.mailFrom));
      }
      return new FileMail(mail.dir, brand.mailFrom);
    },
  },
  {
    provide: LLM,
    inject: [CONFIG],
    useFactory: ({ llm }: AppConfig) => (llm.driver === 'http' ? new HttpLlm(llm) : new FakeLlm()),
  },
  {
    provide: IMAGE,
    inject: [CONFIG],
    useFactory: ({ image }: AppConfig) =>
      image.driver === 'fal' ? new FalImage(image.apiKey, image.model) : new FakeImage(),
  },
  {
    provide: PAYMENTS,
    inject: [CONFIG, REDIS],
    useFactory: ({ payments, webOrigin }: AppConfig, redis: Redis) => {
      if (payments.driver === 'creem') return new CreemPayments(payments);
      if (payments.driver === 'fake')
        return new FakePayments(redis, payments.webhookSecret, webOrigin);
      return new DisabledPayments();
    },
  },
];

const services = [
  ActivityLog,
  Cookies,
  CronRegistry,
  Csrf,
  GuestSessions,
  JobRegistry,
  Mailer,
  NotificationLease,
  Plans,
  Queues,
  RateLimiter,
  Sessions,
  WeddingAccessService,
];

/** Everything feature modules may inject without importing anything. */
@Global()
@Module({})
export class PlatformModule {
  /** `budget`: which error report budget this process uses (see report-store.ts). */
  static forRoot(config: AppConfig, logger: Logger, budget: ReportBudget): DynamicModule {
    return {
      module: PlatformModule,
      providers: [
        { provide: CONFIG, useValue: config },
        { provide: LOGGER, useValue: logger },
        reporter(budget),
        ...providers,
        ...services,
        Connections,
      ],
      exports: [
        CONFIG,
        LOGGER,
        REPORTER,
        ...providers.map((provider) => provider.provide),
        ...services,
      ],
    };
  }
}
