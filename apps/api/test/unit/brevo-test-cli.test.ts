import { afterEach, beforeEach, expect, it, vi } from 'vitest';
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
  'sends one harmless letter without application settings (stdin %s)',
  async (stdin) => {
    fetcher.mockResolvedValue(
      Response.json({ messageId: '<test@relay.example>' }, { status: 201 }),
    );
    const args = stdin ? ['--key-stdin', '--from', 'Stand <stand@x.test>', address] : [address];
    const read = vi.fn(() => 'private-stdin\n');
    expect(await testLetter(args, env, read)).toBe(0);
    expect(read).toHaveBeenCalledTimes(stdin ? 1 : 0);
    expect(fetcher).toHaveBeenCalledTimes(1);
    const init = fetcher.mock.calls[0]![1]!;
    expect(init.headers).toMatchObject({ 'api-key': stdin ? 'private-stdin' : env.BREVO_API_KEY });
    const body = JSON.parse(String(init.body));
    expect(body.sender.email).toBe(stdin ? 'stand@x.test' : env.MAIL_FROM);
    expect(body.headers).toEqual({ idempotencyKey: expect.stringMatching(/^[0-9a-f-]{36}$/) });
    expect(body.to).toEqual([{ email: address, removeTrackingPixel: true }]);
    for (const part of [body.htmlContent, body.textContent]) {
      expect(part).toContain('https://example.com/brevo-check?sample=1');
      expect(part).toContain('Скопируйте');
    }
    for (const check of [
      'accepted <test@relay.example>',
      'отправителя',
      'Спам',
      'DKIM=pass',
      'домен ссылки',
      'List-Unsubscribe',
    ])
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
});
