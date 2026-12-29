/**
 * Decoding a picture or unpacking a spreadsheet takes far more memory than the upload itself,
 * so one queue per API process runs that work for every route, two at a time.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { AppError } from '@wp/core/errors';
import type { RequestHandler } from 'express';

const ACTIVE = 2;
// Each user has at most two uploads in flight (common/bounded-upload.ts), so one account cannot
// fill this line. Even at 10 MiB each, queued inputs total at most 160 MiB.
const WAITING = 16;
// Previews and commits name their owner, so one account sending many at once cannot take
// the waiting places that other people's uploads need.
const PER_OWNER = 2;
const OWNER_RETRY_AFTER_SECONDS = 5;

export class WorkQueue {
  private free = ACTIVE;
  private readonly waiting: (() => void)[] = [];
  /** Running or waiting work per owner. */
  private readonly owners = new Map<string, number>();

  async run<T>(work: () => Promise<T>, signal?: AbortSignal, owner?: string): Promise<T> {
    signal?.throwIfAborted();
    const leave = this.enter(owner);
    try {
      return await this.queued(work, signal);
    } finally {
      leave();
    }
  }

  private enter(owner: string | undefined): () => void {
    if (owner === undefined) return () => {};
    const held = this.owners.get(owner) ?? 0;
    if (held >= PER_OWNER) {
      throw new AppError('rate_limited', 'Wait for your current lists', {
        retryAfter: OWNER_RETRY_AFTER_SECONDS,
      });
    }
    this.owners.set(owner, held + 1);
    return () => {
      const left = (this.owners.get(owner) ?? 1) - 1;
      if (left > 0) this.owners.set(owner, left);
      else this.owners.delete(owner);
    };
  }

  private async queued<T>(work: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    if (this.free > 0) this.free--;
    else await this.wait(signal);
    try {
      // A disconnect can arrive between handoff and resuming the waiter.
      signal?.throwIfAborted();
      return await work();
    } finally {
      const next = this.waiting.shift();
      if (next) next();
      else this.free++;
    }
  }

  private wait(signal?: AbortSignal): Promise<void> {
    if (this.waiting.length >= WAITING) {
      throw new AppError('rate_limited', 'Wait for the current uploads', { retryAfter: 30 });
    }
    return new Promise<void>((resolve, reject) => {
      const start = () => {
        signal?.removeEventListener('abort', cancel);
        resolve();
      };
      const cancel = () => {
        this.waiting.splice(this.waiting.indexOf(start), 1);
        reject(signal?.reason as Error);
      };
      signal?.addEventListener('abort', cancel, { once: true });
      this.waiting.push(start);
    });
  }
}

const queue = new WorkQueue();
const uploadSignal = new AsyncLocalStorage<AbortSignal>();

// Multer has already consumed the request by the time work waits. The response still tells
// us when the browser leaves, without keeping the whole request in the queue.
export const trackUpload: RequestHandler = (req, res, next) => {
  if (!['POST', 'PUT'].includes(req.method) || !req.is('multipart/form-data')) return next();
  const controller = new AbortController();
  res.once('close', () => controller.abort(new AppError('bad_request', 'Upload cancelled')));
  uploadSignal.run(controller.signal, next);
};

/** Aborted once the browser of the current upload has left. */
export const currentUpload = (): AbortSignal | undefined => uploadSignal.getStore();

/**
 * Runs in the shared queue; an upload whose browser has left is dropped instead. Never call it
 * inside a transaction or under a lock: a place can take a while to come free.
 */
export function heavyWork<T>(
  work: () => Promise<T>,
  signal = currentUpload(),
  owner?: string,
): Promise<T> {
  return queue.run(work, signal, owner);
}
