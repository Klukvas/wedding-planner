import { once } from 'node:events';
import { Controller, Module, Post, Res, UploadedFile, UseInterceptors } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { describe, expect, it, vi } from 'vitest';
import { CronRegistry } from '../../src/infra/cron-registry.js';
import { DB, LOGGER } from '../../src/infra/tokens.js';
import { encodePicture, SiteMedia } from '../../src/modules/site/media.service.js';
import { PhotoQueue } from '../../src/modules/site/photo-queue.js';
import { STORAGE } from '../../src/providers/storage/storage.js';

function gate() {
  let open!: () => void;
  const wait = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, wait };
}

describe('photo processing', () => {
  it('starts two and hands each free slot to the oldest waiter', async () => {
    const queue = new PhotoQueue();
    const gates = [gate(), gate(), gate(), gate()];
    const started: number[] = [];
    const jobs = gates.map(({ wait }, i) =>
      queue.run(async () => {
        started.push(i);
        await wait;
        return i;
      }),
    );
    expect(started).toEqual([0, 1]);
    gates[1]!.open();
    await jobs[1];
    expect(started).toEqual([0, 1, 2]);
    gates[0]!.open();
    await jobs[0];
    expect(started).toEqual([0, 1, 2, 3]);
    gates[2]!.open();
    gates[3]!.open();
    await expect(Promise.all(jobs)).resolves.toEqual([0, 1, 2, 3]);
  });

  it('rejects excess work before decoding and immediately reuses a cancelled waiting place', async () => {
    const queue = new PhotoQueue();
    const pause = gate();
    const work = vi.fn(() => pause.wait);
    const jobs = [queue.run(work), queue.run(work)];
    const controller = new AbortController();
    const cancelled = queue.run(work, controller.signal);
    for (let i = 0; i < 15; i++) jobs.push(queue.run(work));
    await expect(queue.run(work)).rejects.toMatchObject({
      status: 429,
      code: 'rate_limited',
      details: { retryAfter: 30 },
    });
    controller.abort();
    jobs.push(queue.run(work));
    await expect(cancelled).rejects.toMatchObject({ name: 'AbortError' });
    expect(work).toHaveBeenCalledTimes(2);
    pause.open();
    await Promise.all(jobs);
    expect(work).toHaveBeenCalledTimes(18);
  });

  it('releases slots after a throw or rejection, including an active cancellation', async () => {
    const queue = new PhotoQueue();
    const pause = gate();
    const controller = new AbortController();
    const active = queue.run(async () => {
      await pause.wait;
      controller.signal.throwIfAborted();
    }, controller.signal);
    const hold = gate();
    const other = queue.run(() => hold.wait);
    const failed = queue.run(() => {
      throw new Error('decode');
    });
    const next = vi.fn(async () => 'saved');
    const saved = queue.run(next);
    controller.abort();
    expect(next).not.toHaveBeenCalled();
    pause.open();
    await expect(active).rejects.toMatchObject({ name: 'AbortError' });
    await expect(failed).rejects.toThrow('decode');
    await expect(saved).resolves.toBe('saved');
    hold.open();
    await other;
  });

  it('skips an already aborted photo and an abort during handoff', async () => {
    const queue = new PhotoQueue();
    const controller = new AbortController();
    const work = vi.fn(async () => {});
    const hold = gate();
    const other = queue.run(() => hold.wait);
    const first = queue.run(async () => {});
    // Run after the first job releases its slot, before the waiter resumes.
    queueMicrotask(() => controller.abort());
    const cancelled = queue.run(work, controller.signal);
    const next = queue.run(async () => 'next');
    await first;
    await expect(cancelled).rejects.toMatchObject({ name: 'AbortError' });
    await expect(queue.run(work, controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(work).not.toHaveBeenCalled();
    await expect(next).resolves.toBe('next');
    hold.open();
    await other;
  });
});

it('cancels a disconnected multipart upload after Multer has read the body', async () => {
  const received = gate();
  const closed = gate();
  let failure: unknown;
  @Controller()
  class Upload {
    @Post()
    @UseInterceptors(FileInterceptor('file'))
    async upload(@UploadedFile() file: { buffer: Buffer }, @Res() response: Response) {
      received.open();
      await once(response, 'close');
      try {
        await encodePicture(file.buffer);
      } catch (error) {
        failure = error;
      } finally {
        closed.open();
      }
    }
  }

  @Module({
    controllers: [Upload],
    providers: [
      SiteMedia,
      { provide: CronRegistry, useValue: { register: vi.fn() } },
      ...[DB, LOGGER, STORAGE].map((provide) => ({ provide, useValue: {} })),
    ],
  })
  class UploadModule {}

  const app = await NestFactory.create(UploadModule, { logger: false, abortOnError: false });
  try {
    await app.listen(0, '127.0.0.1');
    const controller = new AbortController();
    const body = new FormData();
    body.set('file', new Blob(['invalid']), 'upload.jpg');
    const request = fetch(await app.getUrl(), { method: 'POST', signal: controller.signal, body });
    await received.wait;
    controller.abort();
    await expect(request).rejects.toMatchObject({ name: 'AbortError' });
    await closed.wait;
    // Decoding the invalid file instead would have produced unsupported_file.
    expect(failure).toMatchObject({ code: 'bad_request', message: 'Upload cancelled' });
  } finally {
    await app.close();
  }
});
