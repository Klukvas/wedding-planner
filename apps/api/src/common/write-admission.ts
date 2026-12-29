/**
 * The API has few database connections, and the writes of one wedding queue on its row while
 * each holds one. So a write first takes a place here, in memory, after the access guard and
 * before its handler asks for a connection: one person can then never hold more than a few, and
 * the writes over a whole guest list or hall plan share a few places among everybody.
 */
import {
  Injectable,
  type CallHandler,
  type ExecutionContext,
  type NestInterceptor,
} from '@nestjs/common';
import { INTERCEPTORS_METADATA } from '@nestjs/common/constants.js';
import { Reflector } from '@nestjs/core';
import { AppError } from '@wp/core/errors';
import type { Request, Response } from 'express';
import { defer, lastValueFrom, type Observable } from 'rxjs';
import { WorkQueue, type QueueLimits } from '../infra/heavy-work.js';
import { isBulkWrite } from './bulk-write.js';

/** A place comes free within a second or two, so the browser can try again soon. */
const RETRY_AFTER_SECONDS = 2;
const busy = () =>
  new AppError('rate_limited', 'Wait for your current saves', { retryAfter: RETRY_AFTER_SECONDS });

/**
 * Three running writes are as fast for one person as more, since they mostly queue on the same
 * wedding row. The hall plan sends one request per element when many are deleted or locked at
 * once, and a browser keeps at most about 250 requests open, so its waiting line is that long.
 */
export const WRITE_PLACES = { running: 3, waiting: 250 };
/**
 * Bulk writes of all accounts together, so most connections always stay free for everything
 * else. A person reaches this line only from one of their own three places.
 */
export const BULK_PLACES = { running: 4, waiting: 64, perPerson: 3 };

/** One line per person or guest household; a line goes once nothing of theirs runs or waits. */
export class WriteGate {
  private readonly lines = new Map<string, WorkQueue>();

  constructor(private readonly limits: QueueLimits) {}

  /** Keys with something running or waiting. */
  get size(): number {
    return this.lines.size;
  }

  async run<T>(key: string, work: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    const line = this.lines.get(key) ?? this.open(key);
    try {
      return await line.run(work, signal);
    } finally {
      if (line.idle && this.lines.get(key) === line) this.lines.delete(key);
    }
  }

  private open(key: string): WorkQueue {
    const line = new WorkQueue(this.limits);
    this.lines.set(key, line);
    return line;
  }
}

export interface Gates {
  writes: WriteGate;
  bulk: WorkQueue;
}

export const createGates = (): Gates => ({
  writes: new WriteGate({
    active: WRITE_PLACES.running,
    waiting: WRITE_PLACES.waiting,
    perOwner: Infinity,
    full: busy,
    ownerFull: busy,
  }),
  bulk: new WorkQueue({
    active: BULK_PLACES.running,
    waiting: BULK_PLACES.waiting,
    perOwner: BULK_PLACES.perPerson,
    full: busy,
    ownerFull: busy,
  }),
});

/** One of each per API process, used only by the HTTP server. */
export const gates = createGates();

/** What boundedUpload() reads with Multer. */
export function isUpload(request: Request): boolean {
  return Boolean(request.is('multipart/form-data'));
}

/** Carried by the interceptor of boundedUpload(), so its routes can be told from the others. */
export const TAKES_UPLOAD = Symbol('wp:takes-upload');

/**
 * A multipart body on a route of boundedUpload() takes its places there, once Multer has read it.
 * On any other route nobody reads such a body, so the write counts here like every other.
 */
export function takesUpload(
  reflector: Reflector,
  context: ExecutionContext,
  request: Request,
): boolean {
  if (!isUpload(request)) return false;
  const declared = [context.getHandler(), context.getClass()].flatMap(
    (target) => reflector.get<unknown[] | undefined>(INTERCEPTORS_METADATA, target) ?? [],
  );
  return declared.some(
    (interceptor) => typeof interceptor === 'function' && TAKES_UPLOAD in interceptor,
  );
}

/** Who a write counts against; public routes, webhooks and sign-in have nobody. */
export function keyOf(request: Request): string | undefined {
  if (request.session) return `user:${request.session.user.id}`;
  if (request.guest) return `household:${request.guest.householdId}`;
  return undefined;
}

/** Aborts when the browser leaves before its answer went out. */
function leaving(response: Response): AbortSignal {
  const controller = new AbortController();
  const cancel = () => controller.abort(new AppError('bad_request', 'Request cancelled'));
  if (response.closed) cancel();
  else response.once('close', () => !response.writableFinished && cancel());
  return controller.signal;
}

/**
 * Runs the handler once the caller has a place, and for a bulk write a shared one as well. The
 * caller's own place always comes first, so someone waiting for a shared place holds only theirs.
 * A write whose browser has left while waiting never starts; one already running keeps its
 * places until the handler really ends.
 */
export function admit(
  key: string,
  bulk: boolean,
  response: Response,
  handle: () => Observable<unknown>,
  { writes, bulk: shared }: Gates = gates,
): Observable<unknown> {
  return defer(() => {
    const signal = leaving(response);
    const handler = () => lastValueFrom(handle(), { defaultValue: undefined });
    const work = bulk ? () => shared.run(handler, signal, key) : handler;
    return writes.run(key, work, signal);
  });
}

const READS = new Set(['GET', 'HEAD', 'OPTIONS']);

/** Global, so it runs after the guards have named the caller and before route interceptors. */
@Injectable()
export class WriteAdmission implements NestInterceptor {
  constructor(private readonly reflector: Reflector) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const http = context.switchToHttp();
    const request = http.getRequest<Request>();
    const key = keyOf(request);
    if (!key || READS.has(request.method) || takesUpload(this.reflector, context, request)) {
      return next.handle();
    }
    const bulk = isBulkWrite(this.reflector, context, request.body);
    return admit(key, bulk, http.getResponse<Response>(), () => next.handle());
  }
}
