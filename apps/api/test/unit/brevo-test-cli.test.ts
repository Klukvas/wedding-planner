import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { BrevoMail } from '../../src/providers/mail/brevo.js';
import { testLetter } from '../../src/mail/brevo-test.cli.js';

const address = 'recipient@x.test';
const env = { BREVO_API_KEY: 'private-key', MAIL_FROM: 'from@x.test' };
const fetcher = vi.fn<typeof fetch>();
const output: string[] = [];
beforeEach(() => {
  output.length = 0;
  fetcher.mockReset();
  vi.stubGlobal('fetch', fetcher);
  for (const method of ['log', 'error'] as const) {
    vi.spyOn(console, method).mockImplementation((line: string) => {
      output.push(line);
    });
  }
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  expect(output.join(' ')).not.toMatch(/private|@x\.test/);
});

it.each([true, false])(
  'sends HTML then text only without application settings (stdin %s)',
  async (stdin) => {
    fetcher
      .mockResolvedValueOnce(Response.json({ messageId: '<first@relay.example>' }, { status: 201 }))
      .mockResolvedValueOnce(
        Response.json({ messageId: '<second@relay.example>' }, { status: 201 }),
      );
    const args = stdin ? ['--key-stdin', '--from', 'Stand <stand@x.test>', address] : [address];
    const read = vi.fn(() => 'private-stdin\n');
    expect(await testLetter(args, env, read)).toBe(0);
    expect(read).toHaveBeenCalledTimes(stdin ? 1 : 0);
    expect(fetcher).toHaveBeenCalledTimes(2);
    const [html, text] = fetcher.mock.calls.map(([, init]) => {
      expect(init!.method).toBe('POST');
      expect(init!.headers).toMatchObject({
        'api-key': stdin ? 'private-stdin' : env.BREVO_API_KEY,
      });
      const body = JSON.parse(String(init!.body));
      expect(body.sender.email).toBe(stdin ? 'stand@x.test' : env.MAIL_FROM);
      expect(body.headers).toEqual({ idempotencyKey: expect.stringMatching(/^[0-9a-f-]{36}$/) });
      expect(body.to).toEqual([{ email: address, removeTrackingPixel: true }]);
      expect(body.textContent).toContain('Скопируйте');
      return body;
    });
    expect(html.headers.idempotencyKey).not.toBe(text.headers.idempotencyKey);
    expect(html.subject).not.toBe(text.subject);
    const sample = 'https://example.com/brevo-check?sample=';
    expect(html.htmlContent).toContain(`<a href="${sample}html">`);
    expect(html.textContent).toContain(sample + 'html');
    expect(text.textContent).toContain(sample + 'text');
    expect(text).not.toHaveProperty('htmlContent');
    expect(output[0]).toBe('1/2 HTML — Brevo accepted <first@relay.example>');
    expect(output[1]).toBe('2/2 Только текст — Brevo accepted <second@relay.example>');
    for (const check of ['отправителя', 'Спам', 'DKIM=pass', 'домен ссылки', 'List-Unsubscribe'])
      expect(output.join(' ')).toContain(check);
  },
);

it('rejects missing settings, flags and multiple recipients before sending', async () => {
  for (const args of [
    [],
    [address, address],
    ['invalid'],
    ['--key', 'private-key', address],
    ['--from', 'invalid', address],
  ]) {
    expect(await testLetter(args, env)).toBe(1);
  }
  expect(await testLetter([address], { MAIL_FROM: env.MAIL_FROM })).toBe(1);
  expect(await testLetter([address], { BREVO_API_KEY: env.BREVO_API_KEY })).toBe(1);
  expect(fetcher).not.toHaveBeenCalled();
  for (const line of output) expect(line).toContain('Проверьте адрес');
});

it('does not print a key echoed inside a 201 message id', async () => {
  const messageId = `<id-${env.BREVO_API_KEY}@relay.example>`;
  fetcher.mockResolvedValue(Response.json({ messageId }, { status: 201 }));
  expect(await testLetter([address], env)).toBe(1);
  expect(output.join(' ')).not.toContain('accepted');
});

it('never retries or echoes the key or response on failure', async () => {
  fetcher.mockResolvedValue(Response.json({ message: 'private-key ' + address }, { status: 429 }));
  expect(await testLetter([address], env)).toBe(1);
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(output.join(' ')).not.toContain('accepted');
  expect(output.join(' ')).toContain('Письмо не подтверждено');
});

it('reports the accepted first letter if the second fails', async () => {
  fetcher
    .mockResolvedValueOnce(Response.json({ messageId: '<first@relay.example>' }, { status: 201 }))
    .mockRejectedValueOnce(new Error(env.BREVO_API_KEY + address));
  expect(await testLetter([address], env)).toBe(1);
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(output[0]).toContain('accepted <first@relay.example>');
  expect(output[1]).toContain('Brevo принял первое письмо');
  expect(output[2]).toContain('Письмо не подтверждено');
});

it.each([1, 2])('reports a safe 401 hint for letter %i', async (letter) => {
  if (letter === 2)
    fetcher.mockResolvedValueOnce(
      Response.json({ messageId: '<first@relay.example>' }, { status: 201 }),
    );
  fetcher.mockResolvedValueOnce(
    Response.json(
      {
        code: 'unauthorized',
        message: `provider detail ${env.BREVO_API_KEY} ${address} ${env.MAIL_FROM}`,
      },
      { status: 401 },
    ),
  );
  expect(await testLetter([address], env)).toBe(1);
  expect(fetcher).toHaveBeenCalledTimes(letter);
  expect(output.at(-1)).toBe(
    `${letter}/2 Письмо не подтверждено. Brevo HTTP 401 unauthorized (check key or authorised IP)`,
  );
  expect(output.join(' ')).not.toContain('provider detail');
});

it('hides unexpected send errors', async () => {
  vi.spyOn(BrevoMail.prototype, 'send').mockRejectedValueOnce(new Error('Brevo HTTP 401 private'));
  expect(await testLetter([address], env)).toBe(1);
  expect(output.join(' ')).toContain('Проверьте адрес');
});
