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

export class WorkQueue {
  private free = ACTIVE;
  private readonly waiting: (() => void)[] = [];

  async run<T>(work: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    signal?.throwIfAborted();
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

/** Runs in the shared queue; an upload whose browser has left is dropped instead. */
export function heavyWork<T>(work: () => Promise<T>, signal = currentUpload()): Promise<T> {
  return queue.run(work, signal);
}
