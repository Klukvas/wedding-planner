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
const RETRY_AFTER_SECONDS = 5;

/** One per API process; the same counting as uploads, by client address instead of user. */
export const bodies = new UploadPool(BODY_PLACES);

export function needsPlace(request: Request): boolean {
  if (isUpload(request)) return false;
  const length = request.headers['content-length'];
  // Without a length the body is sent in chunks and can be of any size.
  if (length === undefined) return request.headers['transfer-encoding'] !== undefined;
  return Number(length) > LARGE_BODY_BYTES;
}

/** Mounted before the body parsers. */
export function bodyAdmission(internalSecret: string, pool: UploadPool = bodies): RequestHandler {
  return (request: Request, response: Response, next: NextFunction) => {
    if (!needsPlace(request)) return next();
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
