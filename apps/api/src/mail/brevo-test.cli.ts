import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { getBrand } from '@wp/config/brand';
import { z } from 'zod';
import { BrevoMail } from '../providers/mail/brevo.js';

const sample = 'https://example.com/brevo-check?sample=1';
const instruction =
  'Скопируйте ссылку, не открывая её. Проверьте, ведёт ли она прямо на example.com или через другой домен.';

export async function testLetter(
  args: string[],
  env: NodeJS.ProcessEnv,
  readKey = () => readFileSync(0, 'utf8'),
): Promise<number> {
  try {
    const { values, positionals } = parseArgs({
      args,
      allowPositionals: true,
      options: { from: { type: 'string' }, 'key-stdin': { type: 'boolean' } },
    });
    const to = positionals[0];
    const from = values.from ?? env.MAIL_FROM;
    if (!from || positionals.length !== 1 || !to || !z.email().safeParse(to).success) {
      throw new Error();
    }
    const key = (values['key-stdin'] ? readKey() : env.BREVO_API_KEY)?.trim();
    if (!key || /\s/.test(key)) throw new Error();
    const sender = getBrand({ BRAND_NAME: env.BRAND_NAME, MAIL_FROM: from }).mailFrom;
    const mail = new BrevoMail(key, sender);
    const { id } = await mail.send({
      to,
      subject: 'Проверка отправки через Brevo',
      html: `<p>${instruction}</p><p><a href="${sample}">${sample}</a></p>`,
      text: `${instruction}\n\n${sample}`,
    });
    console.log(`Brevo accepted ${id}`);
    console.log('Проверьте отправителя, папку «Спам», DKIM=pass, домен ссылки и List-Unsubscribe.');
    return 0;
  } catch {
    console.error(
      'Письмо не подтверждено. Проверьте адрес, MAIL_FROM или --from, BREVO_API_KEY или --key-stdin и доступ к Brevo.',
    );
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await testLetter(process.argv.slice(2), process.env);
}
