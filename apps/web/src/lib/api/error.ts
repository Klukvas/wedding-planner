import type { ErrorBody, ErrorCode } from '@wp/core/errors';

/** `code` doubles as the key in messages/<locale>/errors.json. */
export class ApiError extends Error {
  constructor(
    readonly code: ErrorCode | 'network',
    readonly status: number,
    readonly details?: unknown,
  ) {
    super(code);
    this.name = 'ApiError';
  }
}

export async function readReply<T>(response: Response): Promise<T> {
  if (response.status === 204) return undefined as T;
  const body = (await response.json().catch(() => null)) as unknown;
  if (response.ok && body !== null) return body as T;
  const error = (body as ErrorBody | null)?.error;
  throw new ApiError(error?.code ?? 'internal_error', response.status, error?.details);
}
