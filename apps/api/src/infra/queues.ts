import { Inject, Injectable, type OnApplicationShutdown } from '@nestjs/common';
import { LIMITS } from '@wp/config/limits';
import { Queue, UnrecoverableError, Worker, type Job, type JobsOptions } from 'bullmq';
import type { Redis } from 'ioredis';
import type { Logger } from '../common/logger.js';
import { describeError } from '../common/safe-error.js';
import type { AppConfig } from '../config/env.js';
import type { ErrorReporter } from '../providers/sentry.js';
import { CronRegistry } from './cron-registry.js';
import { JobRegistry, QUEUE_NAMES, type QueueName } from './job-registry.js';
import { logContext } from './log-context.js';
import { createRedis } from './redis.js';
import { CONFIG, LOGGER, REDIS, REPORTER } from './tokens.js';

const PREFIX = 'wp';

const SETTINGS: Record<QueueName, { concurrency: number; attempts: number; timeoutMs: number }> = {
  mail: { concurrency: 5, attempts: 5, timeoutMs: 30_000 },
  pdf: { concurrency: 2, attempts: 2, timeoutMs: 60_000 },
  ai: { concurrency: 2, attempts: 2, timeoutMs: 120_000 },
  cron: { concurrency: 1, attempts: 1, timeoutMs: 600_000 },
};

/** Mail waits longer and spreads out: a refusing provider needs time, not more calls at once. */
const BACKOFF: Record<QueueName, NonNullable<JobsOptions['backoff']>> = {
  mail: { type: 'exponential', delay: 30_000, jitter: 0.5 },
  pdf: { type: 'exponential', delay: 5_000 },
  ai: { type: 'exponential', delay: 5_000 },
  cron: { type: 'exponential', delay: 5_000 },
};

/** A provider that keeps saying "later" for this long counts as failing after all. */
const RATE_LIMITED_FOR_MS = 86_400_000;

/**
 * The time limit cancels through the signal and never abandons the handler: releasing the slot
 * early would let a retry run beside the first try.
 */
export async function runWithDeadline<T>(
  work: (signal: AbortSignal) => Promise<T>,
  ms: number,
): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error(`Job exceeded ${ms} ms`)), ms);
  try {
    return await work(controller.signal);
  } finally {
    clearTimeout(timer);
  }
}

const ADDRESS = /[^\s<>()"',;:]+@[^\s<>()"',;:]+/g;
const PHONE = /\+?\d[\d ()-]{7,}\d/g;

/**
 * BullMQ keeps the message and stack of a failed job in Redis, and error texts of mail servers
 * or the database quote addresses and row values. Only this copy reaches it.
 */
export function failureForStorage(error: unknown): Error {
  const { message, code, stack } = describeError(error);
  const clean = message.replace(ADDRESS, '[address]').replace(PHONE, '[number]');
  const safe =
    error instanceof UnrecoverableError ? new UnrecoverableError(clean) : new Error(clean);
  if (code) Object.assign(safe, { code });
  safe.stack = `${safe.name}: ${clean}\n${stack}`;
  return safe;
}

@Injectable()
export class Queues implements OnApplicationShutdown {
  private readonly queues = new Map<QueueName, Queue>();
  private readonly workers: Worker[] = [];
  private readonly workerConnections: Redis[] = [];

  constructor(
    @Inject(REDIS) private readonly redis: Redis,
    @Inject(CONFIG) private readonly config: AppConfig,
    @Inject(LOGGER) private readonly logger: Logger,
    @Inject(REPORTER) private readonly reporter: ErrorReporter,
    private readonly registry: JobRegistry,
    private readonly cron: CronRegistry,
  ) {}

  private queue(name: QueueName): Queue {
    let queue = this.queues.get(name);
    if (!queue) {
      queue = new Queue(name, { connection: this.redis, prefix: PREFIX });
      this.queues.set(name, queue);
    }
    return queue;
  }

  async add(queue: QueueName, jobName: string, data: unknown, options?: JobsOptions) {
    // BullMQ ignores an add under the id of a retained failed job, so that one has to go first.
    if (options?.jobId) {
      const previous = await this.queue(queue).getJob(options.jobId);
      if (previous && (await previous.isFailed())) await previous.remove();
    }
    const job = await this.queue(queue).add(jobName, data, {
      attempts: SETTINGS[queue].attempts,
      backoff: BACKOFF[queue],
      removeOnComplete: true,
      removeOnFail: { age: 3 * 86_400 },
      ...options,
    });
    return job.id!;
  }

  /** Called by the worker process (and tests) after all modules have registered handlers. */
  async startWorkers(): Promise<void> {
    this.registry.register('cron', 'tick', (_data, { signal }) =>
      this.cron.runAll(new Date(), signal),
    );
    for (const name of QUEUE_NAMES) {
      const connection = createRedis(this.config.redisUrl, 'worker');
      this.workerConnections.push(connection);
      const worker = new Worker(
        name,
        // Queue and job name are constants of the code; the id and the data never reach a log.
        (job: Job) =>
          logContext.run({ job: `${name}:${job.name}` }, async () => {
            const handler = this.registry.get(name, job.name);
            if (!handler) throw new Error(`No handler for ${name}:${job.name}`);
            const context = { jobId: job.id!, attempt: job.attemptsMade + 1 };
            try {
              return await runWithDeadline(
                (signal) => handler(job.data, { ...context, signal }),
                SETTINGS[name].timeoutMs,
              );
            } catch (error) {
              const wait = (error as { retryAfterMs?: unknown }).retryAfterMs;
              const young = Date.now() - job.timestamp < RATE_LIMITED_FOR_MS;
              if (name !== 'mail' || typeof wait !== 'number' || !young) {
                throw failureForStorage(error);
              }
              // Pauses the whole queue and puts the job back without using up an attempt.
              await this.queue(name).rateLimit(wait);
              throw Worker.RateLimitError();
            }
          }),
        {
          connection,
          prefix: PREFIX,
          concurrency: SETTINGS[name].concurrency,
          ...(name === 'mail'
            ? { limiter: { max: this.config.mailRatePerSecond, duration: 1000 } }
            : {}),
        },
      );
      // Payloads are never logged: they may carry personal data.
      worker.on('failed', (job, error) => {
        this.logger.error({ err: error, queue: name, job: job?.name, id: job?.id }, 'Job failed');
        this.reporter.capture(error);
      });
      worker.on('error', (error) => this.logger.error({ err: error, queue: name }, 'Worker error'));
      this.workers.push(worker);
    }
    await Promise.all(this.workers.map((worker) => worker.waitUntilReady()));
  }

  async scheduleCron(): Promise<void> {
    await this.queue('cron').upsertJobScheduler(
      'tick',
      { every: LIMITS.cronEveryMinutes * 60_000 },
      { name: 'tick', opts: { removeOnComplete: true, removeOnFail: { age: 86_400 } } },
    );
  }

  async onApplicationShutdown(): Promise<void> {
    await Promise.all(this.workers.map((worker) => worker.close()));
    await Promise.all([...this.queues.values()].map((queue) => queue.close()));
    for (const connection of this.workerConnections) connection.disconnect();
  }
}
