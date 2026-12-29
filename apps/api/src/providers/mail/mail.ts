export interface MailMessage {
  to: string;
  subject: string;
  html: string;
  text: string;
  replyTo?: string;
  /** e.g. List-Unsubscribe. */
  headers?: Record<string, string>;
  /** Lets the provider drop a duplicate send after a retry. */
  idempotencyKey?: string;
}

/** The provider asks to come back later; nothing was sent. */
export class MailRateLimited extends Error {
  constructor(
    readonly retryAfterMs: number,
    message = 'Mail provider rate limit',
  ) {
    super(message);
    this.name = 'MailRateLimited';
  }
}

export class MailOutcomeUnknown extends Error {
  constructor(message = 'Mail outcome unknown') {
    super(message);
    this.name = 'MailOutcomeUnknown';
  }
}

export interface MailProvider {
  send(message: MailMessage): Promise<{ id: string }>;
}

export const MAIL = Symbol('MAIL');
