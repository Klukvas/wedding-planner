import { randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { MailMessage, MailProvider } from './mail.js';

export type StoredMail = MailMessage & { id: string; from: string; sentAt: string };

/** Writes each message to a JSON file (and its HTML next to it) instead of sending. */
export class FileMail implements MailProvider {
  constructor(
    private readonly dir: string,
    private readonly from: string,
  ) {}

  async send(message: MailMessage): Promise<{ id: string }> {
    await mkdir(this.dir, { recursive: true });
    const id = randomUUID();
    const base = join(this.dir, `${Date.now()}-${id}`);
    const stored: StoredMail = {
      ...message,
      id,
      from: this.from,
      sentAt: new Date().toISOString(),
    };
    await writeFile(`${base}.html`, message.html);
    await writeFile(`${base}.json`, JSON.stringify(stored, null, 2));
    return { id };
  }
}

/** Newest last; for tests and local debugging. */
export async function readFileMail(dir: string, to?: string): Promise<StoredMail[]> {
  const names = await readdir(dir).catch(() => [] as string[]);
  const messages = await Promise.all(
    names
      .filter((name) => name.endsWith('.json'))
      .sort()
      .map(async (name) => JSON.parse(await readFile(join(dir, name), 'utf8')) as StoredMail),
  );
  return to ? messages.filter((message) => message.to === to) : messages;
}
