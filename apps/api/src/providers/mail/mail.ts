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

export interface MailProvider {
  send(message: MailMessage): Promise<{ id: string }>;
}

export const MAIL = Symbol('MAIL');
