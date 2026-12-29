/**
 * Multer keeps a whole file in memory before anything else sees it, so the number of uploads
 * being received at once is what bounds the memory they take. Every multipart route goes
 * through boundedUpload() instead of a bare FileInterceptor.
 */
import {
  mixin,
  type CallHandler,
  type ExecutionContext,
  type NestInterceptor,
  type Type,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { FileInterceptor } from '@nestjs/platform-express';
import type { MulterOptions } from '@nestjs/platform-express/multer/interfaces/multer-options.interface.js';
import { AppError } from '@wp/core/errors';
import type { Request, Response } from 'express';
import type { Observable } from 'rxjs';
import { isBulkWrite } from './bulk-write.js';
import { admit, isUpload, keyOf, TAKES_UPLOAD } from './write-admission.js';

/**
 * The largest body is 10 MiB, so 16 bodies hold at most 160 MiB. The heavy work after the body
 * (photos, contract pictures, spreadsheets) runs two at a time in infra/heavy-work.ts, and the
 * idle process takes about 250 MiB. With the worst input of each kind the API stayed near 1 GiB
 * without page cache (docs/plan/evidence/launch-memory.md), under its 1184 MiB. The web editor
 * sends one file at a time, so two per user is never in the way.
 */
export const UPLOAD_PLACES = { total: 16, perUser: 2 };
/** Uploads finish within seconds; the hourly limits are what stop a flood. */
const RETRY_AFTER_SECONDS = 10;

export class UploadPool {
  private held = 0;
  private readonly users = new Map<string, number>();

  constructor(private readonly places = UPLOAD_PLACES) {}

  get size(): number {
    return this.held;
  }

  heldBy(userId: string): number {
    return this.users.get(userId) ?? 0;
  }

  /** A release that only counts once, or null when no place is free. */
  take(userId: string): (() => void) | null {
    const mine = this.heldBy(userId);
    if (mine >= this.places.perUser || this.held >= this.places.total) return null;
    this.users.set(userId, mine + 1);
    this.held++;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.held--;
      const left = this.heldBy(userId) - 1;
      if (left > 0) this.users.set(userId, left);
      else this.users.delete(userId);
    };
  }
}

/** One per API process, shared by every multipart route. */
export const uploads = new UploadPool();

/**
 * What takes a place here; body-admission.ts counts every other large body and the global write
 * admission every other write.
 */
export { isUpload };

const reflector = new Reflector();

/**
 * Runs after the access guard, so request.session names the caller, and before Multer reads
 * anything. A refused request is answered without its body being read into memory. The write
 * place (common/write-admission.ts) is taken only once the body is in, so a slow upload does not
 * keep the person's other saves waiting.
 */
export function boundedUpload(
  field: string,
  options: MulterOptions,
  pool: UploadPool = uploads,
): Type<NestInterceptor> {
  const Files = FileInterceptor(field, options);

  class BoundedUpload implements NestInterceptor {
    static readonly [TAKES_UPLOAD] = true;
    private readonly files = new Files() as NestInterceptor;

    intercept(context: ExecutionContext, next: CallHandler): Promise<Observable<unknown>> {
      const http = context.switchToHttp();
      const request = http.getRequest<Request>();
      // A JSON request to the same route has nothing to buffer beyond the body parser's limit,
      // and the global write admission has already given it its place.
      if (!isUpload(request)) return Promise.resolve(this.files.intercept(context, next));
      const response = http.getResponse<Response>();
      const key = hold(pool, request, response);
      // Multer has filled in the other fields by the time it hands on.
      const admitted = {
        handle: () => {
          const bulk = isBulkWrite(reflector, context, request.body);
          return admit(key, bulk, response, () => next.handle());
        },
      };
      return Promise.resolve(this.files.intercept(context, admitted));
    }
  }
  return mixin(BoundedUpload);
}

/** Takes an upload place and answers whose writes the upload counts against. */
function hold(pool: UploadPool, request: Request, response: Response): string {
  const userId = request.session?.user.id;
  const key = keyOf(request);
  if (!userId || !key) throw new AppError('unauthenticated');
  const release = pool.take(userId);
  if (!release) {
    throw new AppError('rate_limited', 'Too many uploads at once', {
      retryAfter: RETRY_AFTER_SECONDS,
    });
  }
  // 'close' comes once the response is over: sent, failed or abandoned by the browser.
  response.once('close', release);
  if (response.closed) {
    // The browser left while the guard was checking; nothing would read the rest.
    release();
    throw new AppError('bad_request', 'Upload cancelled');
  }
  return key;
}
