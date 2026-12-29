/**
 * The JSON and form parsers read a whole body into memory before any guard has looked at the
 * caller, so a stranger could have as many bodies parsed at once as connections they open. A body
 * above 64 KiB, or one that does not say how long it is, needs a place before a parser sees it.
 * Multipart bodies are not counted here: boundedUpload() takes a place for them after sign-in and
 * before Multer reads anything, and both use the same test for what an upload is.
 */
import { AppError } from '@wp/core/errors';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { isUpload, UploadPool } from './bounded-upload.js';
import { clientIp } from './client-ip.js';

/**
 * Ordinary requests are far below the size, so only a large save, such as a pasted guest list,
 * can ever wait here. Two per address keep one stranger from holding every place.
 */
export const BODY_PLACES = { total: 4, perUser: 2 };
export const LARGE_BODY_BYTES = 64 * 1024;
/** The JSON parser's limit in bootstrap.ts: a body said to be longer can only be refused. */
export const PARSED_MAX_BYTES = 1024 * 1024;
const RETRY_AFTER_SECONDS = 5;
/**
 * Caddy gives an ordinary body 60 s (deploy/Caddyfile). Its own cut can reach an HTTP/1.1 client
 * as an empty 200, so the API ends a body still arriving a little sooner: Caddy then answers with
 * its JSON 503. A body that holds a place gets only the time its length needs at a slow mobile
 * link, so slow senders cannot keep every place for long. Uploads keep Caddy's ten minutes and are
 * not timed here.
 */
export interface BodyDeadlines {
  /** A small body, which takes no place. */
  smallMs: number;
  /** A counted body gets this plus its length at `bytesPerSecond`, at most `maxMs`. */
  baseMs: number;
  bytesPerSecond: number;
  maxMs: number;
  /** A counted body that does not say how long it is. */
  unknownLengthMs: number;
}

// An honest 1 MiB save gets 42 s; at 256 kbit/s it needs 32 s.
export const BODY_DEADLINES: BodyDeadlines = {
  smallMs: 50_000,
  baseMs: 10_000,
  bytesPerSecond: 32 * 1024,
  maxMs: 50_000,
  unknownLengthMs: 20_000,
};

export function deadlineMs(request: Request, deadlines: BodyDeadlines = BODY_DEADLINES): number {
  if (!needsPlace(request)) return deadlines.smallMs;
  const length = request.headers['content-length'];
  if (length === undefined) return deadlines.unknownLengthMs;
  const needed = deadlines.baseMs + (Number(length) / deadlines.bytesPerSecond) * 1000;
  return Math.min(deadlines.maxMs, Math.ceil(needed));
}

/** One per API process; the same counting as uploads, by client address instead of user. */
export const bodies = new UploadPool(BODY_PLACES);

export function needsPlace(request: Request): boolean {
  if (isUpload(request)) return false;
  const length = request.headers['content-length'];
  // Without a length the body is sent in chunks and can be of any size.
  if (length === undefined) return request.headers['transfer-encoding'] !== undefined;
  return Number(length) > LARGE_BODY_BYTES;
}

function hasBody(request: Request): boolean {
  const length = request.headers['content-length'];
  if (length === undefined) return request.headers['transfer-encoding'] !== undefined;
  return Number(length) > 0;
}

/** A body that has fully arrived is never cut, however long its handler runs. */
function bodyDeadline(request: Request, response: Response, deadlines: BodyDeadlines): void {
  if (isUpload(request) || !hasBody(request)) return;
  const timer = setTimeout(
    () => {
      if (!request.complete) request.socket.destroy();
    },
    deadlineMs(request, deadlines),
  );
  const stop = () => clearTimeout(timer);
  request.once('end', stop);
  response.once('close', stop);
}

/** Mounted before the body parsers. */
export function bodyAdmission(
  internalSecret: string,
  pool: UploadPool = bodies,
  deadlines: BodyDeadlines = BODY_DEADLINES,
): RequestHandler {
  return (request: Request, response: Response, next: NextFunction) => {
    bodyDeadline(request, response, deadlines);
    if (!needsPlace(request)) return next();
    // Refused as the parser would refuse it, without a place: "busy, try again" would be wrong.
    if (Number(request.headers['content-length']) > PARSED_MAX_BYTES) {
      return next(new AppError('payload_too_large', 'Request body is too large'));
    }
    const release = pool.take(clientIp(request, internalSecret));
    if (!release) {
      return next(
        new AppError('unavailable', 'Busy, try again shortly', { retryAfter: RETRY_AFTER_SECONDS }),
      );
    }
    // 'close' comes once the answer is sent or the connection is gone. Until the answer, the parsed
    // body hangs on the request that the guards and the handler still use, so its memory cannot go
    // sooner. A body cut off half way is dropped by the parser at the same moment. When the browser
    // leaves during a handler, that handler finishes with the body a little after the place is back.
    response.once('close', release);
    next();
  };
}
