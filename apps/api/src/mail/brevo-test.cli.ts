import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { getBrand } from '@wp/config/brand';
import { z } from 'zod';
import { BrevoMail } from '../providers/mail/brevo.js';

const sample = 'https://example.com/brevo-check?sample=';
const instruction =
  'Скопируйте ссылку, не открывая её. Проверьте, ведёт ли она прямо на example.com или через другой домен.';

// Only display the adapter's fixed diagnostics, even if an unexpected error escapes send().
const safeReason =
  /^Brevo (?:(?:connection|request) failed|HTTP [0-9]{3}(?: (?:invalid_parameter|missing_parameter|out_of_range|unauthorized|document_not_found|method_not_allowed|not_enough_credits|duplicate_parameter|duplicate_request|account_under_validation|permission_denied))?(?: \(check (?:key or authorised IP|activation or credits)\))?)$/;

export async function testLetter(
  args: string[],
  env: NodeJS.ProcessEnv,
  readKey = () => readFileSync(0, 'utf8'),
): Promise<number> {
  let firstAccepted = false;
  let reason = '';
  function sendFailed(error: unknown): never {
    if (error instanceof Error && safeReason.test(error.message)) reason = error.message;
    throw error;
  }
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
    const htmlLink = sample + 'html';
    const first = await mail
      .send({
        to,
        subject: 'Проверка Brevo 1/2 — HTML и текст',
        html: `<p>${instruction}</p><p><a href="${htmlLink}">${htmlLink}</a></p>`,
        text: `${instruction}\n\n${htmlLink}`,
      })
      .catch(sendFailed);
    firstAccepted = true;
    console.log(`1/2 HTML — Brevo accepted ${first.id}`);
    const second = await mail
      .send({
        to,
        subject: 'Проверка Brevo 2/2 — только текст',
        text: `${instruction}\n\n${sample}text`,
      })
      .catch(sendFailed);
    console.log(`2/2 Только текст — Brevo accepted ${second.id}`);
    console.log('Проверьте отправителя, папку «Спам», DKIM=pass, домен ссылки и List-Unsubscribe.');
    return 0;
  } catch {
    if (firstAccepted) console.error('Brevo принял первое письмо. Ошибка при отправке второго.');
    if (reason) {
      console.error(`${firstAccepted ? '2/2' : '1/2'} Письмо не подтверждено. ${reason}`);
      return 1;
    }
    console.error(
      'Письмо не подтверждено. Проверьте адрес, MAIL_FROM или --from, BREVO_API_KEY или --key-stdin и доступ к Brevo.',
    );
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await testLetter(process.argv.slice(2), process.env);
}
