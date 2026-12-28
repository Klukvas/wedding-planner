import { AppError } from '@wp/core/errors';

const ACTIVE = 2;
// The editor sends one file at a time. Even at 10 MiB each, queued inputs total at most 160 MiB.
const WAITING = 16;

export class PhotoQueue {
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
      throw new AppError('rate_limited', 'Wait for the current photos', { retryAfter: 30 });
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
