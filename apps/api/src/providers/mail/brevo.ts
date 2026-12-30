import { randomUUID } from 'node:crypto';
import {
  MailOutcomeUnknown,
  MailRateLimited,
  type MailMessage,
  type MailProvider,
} from './mail.js';
import { parseSender, type Sender } from './sender.js';

const codes = new Set([
  'invalid_parameter',
  'missing_parameter',
  'out_of_range',
  'unauthorized',
  'document_not_found',
  'method_not_allowed',
  'not_enough_credits',
  'duplicate_parameter',
  'duplicate_request',
  'account_under_validation',
  'permission_denied',
]);

/** Only failures known to precede acceptance may release a first claim. */
export class BrevoRefusal extends Error {}

// Fetch errors and their causes can include request data. Only retain the failure class.
function transportFailure(error: unknown): Error {
  const cause = error instanceof Error ? error.cause : undefined;
  const detail = (cause ?? error) as { code?: unknown; syscall?: unknown } | null;
  const code = detail?.code;
  if (
    typeof code === 'string' &&
    (['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'UND_ERR_CONNECT_TIMEOUT'].includes(code) ||
      (code === 'ETIMEDOUT' && detail?.syscall === 'connect'))
  )
    return new BrevoRefusal('Brevo connection failed');
  return new Error('Brevo request failed');
}

function failure(status: number, code?: string): string {
  const hint =
    status === 401
      ? ' (check key or authorised IP)'
      : status === 402
        ? ' (check activation or credits)'
        : '';
  return `Brevo HTTP ${status}${code ? ' ' + code : ''}${hint}`;
}

// Receipts store this value and the test-letter command prints it verbatim.
function safeMessageId(id: unknown, recipient: string, apiKey: string): id is string {
  if (typeof id !== 'string' || id.length > 200) return false;
  const host = /^<[a-z0-9_+-]+(?:\.[a-z0-9_+-]+)*@([a-z0-9.-]+)>$/i.exec(id)?.[1];
  if (!host || !host.split('.').every((label) => /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i.test(label)))
    return false;
  return !id.includes(apiKey) && !id.toLowerCase().includes(recipient.toLowerCase());
}

export class BrevoMail implements MailProvider {
  private readonly sender: Sender;

  constructor(
    private readonly apiKey: string,
    from: string,
    private readonly fetcher: typeof fetch = fetch,
  ) {
    this.sender = parseSender(from);
  }

  async send(message: Omit<MailMessage, 'html'> & { html?: string }): Promise<{ id: string }> {
    // Brevo adds its own List-Unsubscribe. Keep the application's visible link in the body.
    const headers = Object.fromEntries(
      Object.entries(message.headers ?? {}).filter(
        ([key]) => !/^(list-unsubscribe(-post)?|idempotencykey)$/i.test(key),
      ),
    );
    let response: Response;
    try {
      response = await this.fetcher('https://api.brevo.com/v3/smtp/email', {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(15_000),
        headers: { 'api-key': this.apiKey, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sender: this.sender,
          // Ignored below Enterprise. Even removing the open pixel leaves links rewritten.
          to: [{ email: message.to, removeTrackingPixel: true }],
          subject: message.subject,
          htmlContent: message.html,
          textContent: message.text,
          replyTo: message.replyTo ? { email: message.replyTo } : undefined,
          headers: { ...headers, idempotencyKey: message.idempotencyKey ?? randomUUID() },
        }),
      });
    } catch (error) {
      throw transportFailure(error);
    }

    const { status } = response;
    const body = (await response.json().catch(() => null)) as {
      code?: unknown;
      messageId?: unknown;
    } | null;
    const code = typeof body?.code === 'string' && codes.has(body.code) ? body.code : undefined;
    const reason = failure(status, code);
    // A rejected request might have consumed the UUID. A duplicate proves no acceptance.
    if (code === 'duplicate_parameter') throw new MailOutcomeUnknown(reason);
    if (code === 'duplicate_request') throw new Error(reason);
    if (status === 429) {
      const seconds = Number(response.headers.get('x-sib-ratelimit-reset'));
      const wait = Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : 1000;
      throw new MailRateLimited(Math.min(wait, 15 * 60_000), reason);
    }
    if (
      [400, 401, 402, 403, 406].includes(status) &&
      typeof body?.code === 'string' &&
      body.code.trim()
    )
      throw new BrevoRefusal(reason);
    const id = body?.messageId;
    if (status !== 201 || body?.code !== undefined || !safeMessageId(id, message.to, this.apiKey))
      throw new Error(reason);
    return { id };
  }
}
