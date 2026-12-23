import { Inject, Injectable, type OnApplicationShutdown } from '@nestjs/common';
import { LIMITS } from '@wp/config/limits';
import { Queue, Worker, type Job, type JobsOptions } from 'bullmq';
import type { Redis } from 'ioredis';
import type { Logger } from '../common/logger.js';
import type { AppConfig } from '../config/env.js';
import type { ErrorReporter } from '../providers/sentry.js';
import { CronRegistry } from './cron-registry.js';
import { JobRegistry, QUEUE_NAMES, type QueueName } from './job-registry.js';
import { createRedis } from './redis.js';
import { CONFIG, LOGGER, REDIS, REPORTER } from './tokens.js';

const PREFIX = 'wp';

const SETTINGS: Record<QueueName, { concurrency: number; attempts: number; timeoutMs: number }> = {
  mail: { concurrency: 5, attempts: 5, timeoutMs: 30_000 },
  pdf: { concurrency: 2, attempts: 2, timeoutMs: 60_000 },
  ai: { concurrency: 2, attempts: 2, timeoutMs: 120_000 },
  cron: { concurrency: 1, attempts: 1, timeoutMs: 600_000 },
};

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
    const job = await this.queue(queue).add(jobName, data, {
      attempts: SETTINGS[queue].attempts,
      backoff: { type: 'exponential', delay: 5_000 },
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
        async (job: Job) => {
          const handler = this.registry.get(name, job.name);
          if (!handler) throw new Error(`No handler for ${name}:${job.name}`);
          const context = { jobId: job.id!, attempt: job.attemptsMade + 1 };
          return runWithDeadline(
            (signal) => handler(job.data, { ...context, signal }),
            SETTINGS[name].timeoutMs,
          );
        },
        { connection, prefix: PREFIX, concurrency: SETTINGS[name].concurrency },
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
