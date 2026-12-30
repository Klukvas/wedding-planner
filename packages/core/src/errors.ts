/** Stable error keys returned by the API; the web app translates them (messages/<locale>/errors.json). */
export const ERROR_STATUS = {
  bad_request: 400,
  validation_failed: 400,
  unauthenticated: 401,
  invalid_credentials: 401,
  csrf_failed: 403,
  forbidden: 403,
  read_only: 403,
  email_not_verified: 403,
  invite_email_mismatch: 403,
  plan_limit_reached: 403,
  feature_unavailable: 403,
  not_found: 404,
  conflict: 409,
  email_taken: 409,
  terms_required: 400,
  documents_changed: 409,
  subdomain_taken: 409,
  stale_version: 409,
  seat_taken: 409,
  not_enough_seats: 409,
  guest_not_invited: 409,
  link_revoked: 410,
  link_reissue_required: 409,
  token_invalid: 410,
  deadline_passed: 409,
  confirmation_required: 409,
  active_share_confirmation_required: 409,
  household_mismatch: 409,
  plus_one_limit: 409,
  limit_reached: 409,
  nothing_to_print: 409,
  plan_too_large: 409,
  currency_locked: 409,
  unlink_on_hold: 409,
  consent_required: 400,
  consent_text_changed: 409,
  payload_too_large: 413,
  unsupported_file: 415,
  rate_limited: 429,
  internal_error: 500,
  not_configured: 503,
  unavailable: 503,
} as const;

export type ErrorCode = keyof typeof ERROR_STATUS;
export const ERROR_CODES = Object.keys(ERROR_STATUS) as ErrorCode[];

export interface ErrorBody {
  error: { code: ErrorCode; message: string; details?: unknown };
}

export class AppError extends Error {
  readonly status: number;

  constructor(
    readonly code: ErrorCode,
    message?: string,
    readonly details?: unknown,
  ) {
    super(message ?? code);
    this.name = 'AppError';
    this.status = ERROR_STATUS[code];
  }
}
