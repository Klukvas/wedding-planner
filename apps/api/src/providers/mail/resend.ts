import { MailRateLimited, type MailMessage, type MailProvider } from './mail.js';

const DEFAULT_WAIT_MS = 1000;
/** A spent daily quota asks for hours; the queue looks again sooner. */
const MAX_WAIT_MS = 15 * 60_000;

export class ResendMail implements MailProvider {
  constructor(
    private readonly apiKey: string,
    private readonly from: string,
    private readonly fetcher: typeof fetch = fetch,
  ) {}

  async send(message: MailMessage): Promise<{ id: string }> {
    const response = await this.fetcher('https://api.resend.com/emails', {
      method: 'POST',
      signal: AbortSignal.timeout(15_000),
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        'Content-Type': 'application/json',
        ...(message.idempotencyKey ? { 'Idempotency-Key': message.idempotencyKey } : {}),
      },
      body: JSON.stringify({
        from: this.from,
        to: [message.to],
        subject: message.subject,
        html: message.html,
        text: message.text,
        reply_to: message.replyTo,
        headers: message.headers,
      }),
    });
    if (response.status === 429) {
      const seconds = Number(response.headers.get('retry-after'));
      const wait = seconds > 0 ? seconds * 1000 : DEFAULT_WAIT_MS;
      throw new MailRateLimited(Math.min(wait, MAX_WAIT_MS));
    }
    if (!response.ok) throw new Error(`Mail provider answered ${response.status}`);
    const body = (await response.json()) as { id: string };
    return { id: body.id };
  }
}
