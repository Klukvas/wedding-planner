import { Injectable } from '@nestjs/common';

export const QUEUE_NAMES = ['mail', 'pdf', 'ai', 'cron'] as const;
export type QueueName = (typeof QUEUE_NAMES)[number];

export interface JobContext {
  jobId: string;
  /** 1 on the first try. */
  attempt: number;
  /** Aborts at the queue's time limit; long work must watch it, the slot stays taken until then. */
  signal: AbortSignal;
}

export type JobHandler = (data: unknown, context: JobContext) => Promise<unknown>;

/** Feature modules register their processors in onModuleInit; only the worker runs them. */
@Injectable()
export class JobRegistry {
  private readonly handlers = new Map<string, JobHandler>();

  register(queue: QueueName, jobName: string, handler: JobHandler): void {
    const key = `${queue}:${jobName}`;
    if (this.handlers.has(key)) throw new Error(`Duplicate job handler ${key}`);
    this.handlers.set(key, handler);
  }

  get(queue: QueueName, jobName: string): JobHandler | undefined {
    return this.handlers.get(`${queue}:${jobName}`);
  }
}
