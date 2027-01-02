import { AsyncLocalStorage } from 'node:async_hooks';

/** What a log line may say about the work it belongs to: request number or queue and job name. */
export interface LogContext {
  reqId?: string;
  job?: string;
}

export const logContext = new AsyncLocalStorage<LogContext>();

/**
 * Express middleware, right after pino-http, which sets `req.id`. The body parsers and Multer
 * carry the async context through their callbacks, so guards and handlers still see it.
 */
export function requestContext(req: { id?: unknown }, _res: unknown, next: () => void): void {
  const { id } = req;
  logContext.run(
    typeof id === 'string' || typeof id === 'number' ? { reqId: String(id) } : {},
    next,
  );
}
