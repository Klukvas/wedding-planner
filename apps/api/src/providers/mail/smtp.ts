import { createTransport, type Transporter } from 'nodemailer';
import type { MailMessage, MailProvider } from './mail.js';

export class SmtpMail implements MailProvider {
  private readonly transport: Transporter;

  constructor(
    url: string,
    private readonly from: string,
  ) {
    this.transport = createTransport(url);
  }

  async send(message: MailMessage): Promise<{ id: string }> {
    const { idempotencyKey: _unused, ...mail } = message;
    const info = (await this.transport.sendMail({ ...mail, from: this.from })) as {
      messageId: string;
    };
    return { id: info.messageId };
  }
}
