import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { FakeImage } from '../../src/providers/image/fake.js';
import { FalImage } from '../../src/providers/image/fal.js';
import { FakeLlm } from '../../src/providers/llm/fake.js';
import { HttpLlm, type HttpLlmOptions } from '../../src/providers/llm/http.js';
import { designOutputSchema } from '../../src/modules/ai/design.js';
import { BrevoMail, BrevoRefusal } from '../../src/providers/mail/brevo.js';
import { MailOutcomeUnknown, MailRateLimited } from '../../src/providers/mail/mail.js';
import { CreemPayments } from '../../src/providers/payments/creem.js';
import { signBody } from '../../src/providers/payments/signature.js';
import { FsStorage } from '../../src/providers/storage/fs.js';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const schema = z.object({
  title: z.string().max(40),
  color: z.string().regex(/^#[0-9a-f]{6}$/),
  tone: z.enum(['warm', 'cool']),
  lines: z.array(z.string()).min(1),
});
const request = { task: 'design', system: 's', prompt: 'p', schema };

describe('text generation', () => {
  it('gives the same schema-valid fake answer for the same input', async () => {
    const llm = new FakeLlm();
    const first = await llm.generate(request);
    expect(await llm.generate(request)).toEqual(first);
    expect(schema.safeParse(first.data).success).toBe(true);
    llm.register('design', () => ({ ...first.data, title: 'Custom' }));
    expect((await llm.generate(request)).data.title).toBe('Custom');
  });

  const options: HttpLlmOptions = {
    format: 'messages',
    baseUrl: 'https://llm.example/',
    apiKey: 'k',
    model: 'm',
    extraHeaders: { 'x-version': '1' },
    extraBody: {},
  };
  const answer = { title: 't', color: '#000000', tone: 'warm', lines: ['a'] };

  it.each([
    [
      'messages' as const,
      'https://llm.example/v1/messages',
      { stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify(answer) }] },
    ],
    [
      'chat_completions' as const,
      'https://llm.example/v1/chat/completions',
      { choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(answer) } }] },
    ],
  ])('sends the schema and reads the answer: %s', async (format, url, body) => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(json(body));
    const result = await new HttpLlm({ ...options, format }, fetcher).generate(request);
    expect(result.data).toEqual(answer);
    const [called, init] = fetcher.mock.calls[0]!;
    expect(called).toBe(url);
    expect(String(init!.body)).toContain('"json_schema"');
    expect(init!.headers).toMatchObject({ 'x-version': '1' });
  });

  it.each(['messages', 'chat_completions'] as const)(
    'sends only keywords structured output accepts: %s',
    async (format) => {
      const fetcher = vi.fn<typeof fetch>().mockResolvedValue(json({}, 500));
      const llm = new HttpLlm({ ...options, format }, fetcher);
      for (const sent of [designOutputSchema, schema]) {
        await expect(llm.generate({ ...request, schema: sent })).rejects.toThrow('500');
      }
      const allowed = new Set(
        'type properties required items enum const anyOf allOf $ref $defs additionalProperties description title format minItems'.split(
          ' ',
        ),
      );
      const check = (node: unknown): void => {
        if (Array.isArray(node)) return node.forEach(check);
        if (typeof node !== 'object' || node === null) return;
        for (const [key, value] of Object.entries(node)) {
          expect(allowed, key).toContain(key);
          if (key === 'properties' || key === '$defs')
            Object.values(value as object).forEach(check);
          else if (key === 'minItems') expect(value).toBeLessThanOrEqual(1);
          else if (key === 'additionalProperties') expect(value).toBe(false);
          else if (!['enum', 'const', 'required'].includes(key)) check(value);
        }
      };
      for (const [, init] of fetcher.mock.calls) {
        const body = JSON.parse(String(init!.body));
        check(body.output_config?.format.schema ?? body.response_format.json_schema.schema);
      }
      expect(fetcher).toHaveBeenCalledTimes(2);
    },
  );

  it('still holds the answer to the constraints it did not send', async () => {
    const long = { ...answer, title: 'x'.repeat(41) };
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        json({ stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify(long) }] }),
      );
    await expect(new HttpLlm(options, fetcher).generate(request)).rejects.toThrow('title');
  });

  it('rejects a cut-off answer and a provider error', async () => {
    const cut = vi.fn<typeof fetch>().mockResolvedValue(json({ stop_reason: 'max_tokens' }));
    await expect(new HttpLlm(options, cut).generate(request)).rejects.toThrow('max_tokens');
    const down = vi.fn<typeof fetch>().mockResolvedValue(json({}, 529));
    await expect(new HttpLlm(options, down).generate(request)).rejects.toThrow('529');
  });
});

describe('images', () => {
  it('draws a deterministic placeholder of the requested size', async () => {
    const image = new FakeImage();
    const input = { prompt: 'sage watercolor', width: 320, height: 200 };
    const first = await image.generate(input);
    expect((await image.generate(input)).data.equals(first.data)).toBe(true);
    expect(await sharp(first.data).metadata()).toMatchObject({
      width: 320,
      height: 200,
      format: 'png',
    });
  });

  it('downloads over https only and re-encodes the result', async () => {
    const png = await sharp({
      create: { width: 8, height: 8, channels: 3, background: '#fff' },
    })
      .jpeg()
      .toBuffer();
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(json({ images: [{ url: 'https://cdn.example/a.jpg' }] }))
      .mockResolvedValueOnce(new Response(new Uint8Array(png)));
    const result = await new FalImage('k', 'model/x', fetcher).generate({
      prompt: 'p',
      width: 8,
      height: 8,
    });
    expect(result.mimeType).toBe('image/png');
    expect(fetcher.mock.calls[0]![0]).toBe('https://fal.run/model/x');
    const insecure = vi
      .fn<typeof fetch>()
      .mockResolvedValue(json({ images: [{ url: 'http://cdn.example/a.jpg' }] }));
    await expect(
      new FalImage('k', 'm', insecure).generate({ prompt: 'p', width: 8, height: 8 }),
    ).rejects.toThrow();
  });
});

describe('real payment and mail clients', () => {
  const creem = (fetcher: typeof fetch) =>
    new CreemPayments(
      { apiKey: 'key', webhookSecret: 'whsec', apiBase: 'https://pay.example/v1' },
      fetcher,
    );

  it('creates a checkout with the documented fields', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(json({ id: 'ch_1', checkout_url: 'https://pay.example/c' }));
    const session = await creem(fetcher).createCheckout({
      requestId: 'req',
      planKey: 'couple_full',
      productId: 'prod_1',
      amountMinor: 3900,
      currency: 'USD',
      interval: 'once',
      successUrl: 'https://x.test/ok',
      customerEmail: 'a@x.test',
      metadata: { userId: 'u' },
    });
    expect(session).toEqual({ checkoutId: 'ch_1', url: 'https://pay.example/c' });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(url).toBe('https://pay.example/v1/checkouts');
    expect(init!.headers).toMatchObject({ 'x-api-key': 'key' });
    expect(JSON.parse(String(init!.body))).toEqual({
      product_id: 'prod_1',
      success_url: 'https://x.test/ok',
      request_id: 'req',
      customer: { email: 'a@x.test' },
      metadata: { userId: 'u' },
    });
  });

  it('cancels with the paid period, changes the product and reads every page', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(json({}))
      .mockResolvedValueOnce(json({}))
      .mockResolvedValueOnce(json({ items: [{ id: 'a' }], pagination: { next_page: 2 } }))
      .mockResolvedValueOnce(json({ items: [{ id: 'b' }], pagination: { next_page: null } }))
      .mockResolvedValueOnce(new Response('{}', { status: 404 }));
    const client = creem(fetcher);
    await client.cancelSubscription('sub_1');
    await client.changeSubscription('sub_1', 'prod_2');
    expect(await client.listSubscriptions()).toEqual([{ id: 'a' }, { id: 'b' }]);
    expect(await client.getCheckout('ch_1')).toBeNull();
    const calls = fetcher.mock.calls.map(([url, init]) => [
      (url as string).replace('https://pay.example/v1', ''),
      init?.body ? JSON.parse(init.body as string) : undefined,
    ]);
    expect(calls).toEqual([
      ['/subscriptions/sub_1/cancel', { mode: 'scheduled', onExecute: 'cancel' }],
      [
        '/subscriptions/sub_1/upgrade',
        { product_id: 'prod_2', update_behavior: 'proration-charge-immediately' },
      ],
      ['/subscriptions/search?page_number=1&page_size=100', undefined],
      ['/subscriptions/search?page_number=2&page_size=100', undefined],
      ['/checkouts?checkout_id=ch_1', undefined],
    ]);
  });

  it('reads a product, null when unknown, and an error with the status but not the key', async () => {
    const product = { id: 'prod_1', price: 3900, currency: 'USD', mode: 'test' };
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(json(product))
      .mockResolvedValueOnce(json({}, 404))
      .mockResolvedValueOnce(json({ message: 'bad key creem_test_secret' }, 401));
    const client = new CreemPayments(
      { apiKey: 'creem_test_secret', webhookSecret: 'whsec', apiBase: 'https://pay.example/v1/' },
      fetcher,
    );
    expect(await client.getProduct('prod_1')).toEqual(product);
    expect(await client.getProduct('prod/2')).toBeNull();
    const error: unknown = await client.getProduct('prod_3').catch((e: unknown) => e);
    expect(error).toMatchObject({ status: 401 });
    expect(String((error as Error).message)).not.toContain('creem_test_secret');
    expect(fetcher.mock.calls.map(([url, init]) => [url, init?.method])).toEqual([
      ['https://pay.example/v1/products/prod_1', 'GET'],
      ['https://pay.example/v1/products/prod%2F2', 'GET'],
      ['https://pay.example/v1/products/prod_3', 'GET'],
    ]);
    expect(fetcher.mock.calls[0]![1]!.headers).toMatchObject({ 'x-api-key': 'creem_test_secret' });
  });

  it('verifies the signature over the raw body', () => {
    const body = Buffer.from(
      JSON.stringify({ id: 'e1', eventType: 'checkout.completed', created_at: 1, object: {} }),
    );
    const provider = creem(vi.fn<typeof fetch>());
    const headers = { 'creem-signature': signBody(body, 'whsec') };
    expect(provider.parseWebhook(body, headers)).toMatchObject({ id: 'e1' });
    expect(() => provider.parseWebhook(Buffer.from(`${body} `), headers)).toThrow();
    expect(() => provider.parseWebhook(body, {})).toThrow();
  });
});

describe('Brevo mail', () => {
  const letter = {
    to: 'private@x.test',
    subject: 's',
    html: '<a>unsubscribe</a>',
    text: 'unsubscribe',
  };
  const secret = 'private-api-key';
  const failure = 'private message ' + secret + ' ' + letter.to;
  const provider = (fetcher: typeof fetch) =>
    new BrevoMail(secret, '"Our Brand" <from@x.test>', fetcher);

  it('sends one UUID inside the JSON headers and keeps visible unsubscribe links', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(json({ messageId: '<m@x.test>' }, 201));
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    const uuid = 'b63dec1f-0292-4d8d-a661-918fea477fb5';
    try {
      expect(
        await provider(fetcher).send({
          ...letter,
          idempotencyKey: uuid,
          replyTo: 'help@x.test',
          headers: { 'list-unsubscribe': 'u', 'List-Unsubscribe-Post': 'p', 'X-Test': 'ok' },
        }),
      ).toEqual({ id: '<m@x.test>' });
      expect(timeout).toHaveBeenCalledWith(15_000);
      expect(fetcher).toHaveBeenCalledTimes(1);
      const [url, init] = fetcher.mock.calls[0]!;
      expect(url).toBe('https://api.brevo.com/v3/smtp/email');
      expect(init).toMatchObject({
        method: 'POST',
        redirect: 'error',
        signal: timeout.mock.results[0]!.value,
      });
      expect(init!.headers).toEqual({ 'api-key': secret, 'Content-Type': 'application/json' });
      expect(JSON.parse(String(init!.body))).toEqual({
        sender: { email: 'from@x.test', name: 'Our Brand' },
        to: [{ email: letter.to, removeTrackingPixel: true }],
        subject: letter.subject,
        htmlContent: letter.html,
        textContent: letter.text,
        replyTo: { email: 'help@x.test' },
        headers: { idempotencyKey: uuid, 'X-Test': 'ok' },
      });
    } finally {
      timeout.mockRestore();
    }
  });

  it('omits htmlContent for a text-only message', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(json({ messageId: '<m@x.test>' }, 201));
    const { to, subject, text } = letter;
    await provider(fetcher).send({ to, subject, text });
    const body = JSON.parse(String(fetcher.mock.calls[0]![1]!.body));
    expect(body.textContent).toBe(text);
    expect(body).not.toHaveProperty('htmlContent');
  });

  it.each([
    [400, 'invalid_parameter', BrevoRefusal, 'invalid_parameter'],
    [401, 'unauthorized', BrevoRefusal, 'authorised IP'],
    [402, 'not_enough_credits', BrevoRefusal, 'activation or credits'],
    [403, 'permission_denied', BrevoRefusal, 'permission_denied'],
    [406, 'missing_parameter', BrevoRefusal, 'missing_parameter'],
    [429, 'duplicate_parameter', MailOutcomeUnknown, 'duplicate_parameter'],
    [500, 'duplicate_parameter', MailOutcomeUnknown, 'duplicate_parameter'],
    [400, 'duplicate_request', Error, 'duplicate_request'],
    [503, 'invalid_parameter', Error, 'invalid_parameter'],
    [500, failure, Error, 'HTTP 500'],
  ] as const)('sanitises HTTP %s (%s)', async (status, code, kind, hint) => {
    const error = await provider(async () => json({ code, message: failure }, status))
      .send(letter)
      .catch((e: Error) => e);
    expect(error.constructor).toBe(kind);
    expect(error).toMatchObject({ message: expect.stringContaining(hint) });
    expect(String(error)).toContain(String(status));
    expect(String(error) + JSON.stringify(error)).not.toMatch(/private/);
    expect(error).not.toHaveProperty('cause');
  });

  it.each([
    'ENOTFOUND',
    'EAI_AGAIN',
    'ECONNREFUSED',
    'UND_ERR_CONNECT_TIMEOUT',
    'ECONNRESET',
    'ETIMEDOUT',
    'UND_ERR_SOCKET',
  ])('discards transport details for %s', async (code) => {
    const error = await provider(async () => {
      throw new TypeError(failure, { cause: { code, message: failure } });
    })
      .send(letter)
      .catch((e: Error) => e);
    expect(error.constructor).toBe(
      ['ECONNRESET', 'ETIMEDOUT', 'UND_ERR_SOCKET'].includes(code) ? Error : BrevoRefusal,
    );
    expect(String(error) + JSON.stringify(error)).not.toContain('private');
    expect(error).not.toHaveProperty('cause');
  });

  it.each([
    [undefined, 1000],
    ['bad', 1000],
    ['0', 1000],
    ['2', 2000],
    ['99999', 900000],
  ] as const)(
    'uses the relative reset header %s with fallback and cap',
    async (reset, retryAfterMs) => {
      const headers = new Headers({ 'retry-after': '44' });
      if (reset) headers.set('x-sib-ratelimit-reset', reset);
      const result = provider(async () => new Response(failure, { status: 429, headers })).send(
        letter,
      );
      await expect(result).rejects.toBeInstanceOf(MailRateLimited);
      await expect(result).rejects.toMatchObject({ retryAfterMs, message: 'Brevo HTTP 429' });
    },
  );

  it.each(['<201798300811.5787683@relay.domain.com>', `<${'a'.repeat(191)}@x.test>`])(
    'accepts a bracketed message id up to 200 characters (%s)',
    async (messageId) => {
      const mail = provider(async () => json({ messageId }, 201));
      await expect(mail.send(letter)).resolves.toEqual({ id: messageId });
    },
  );

  it.each([
    [200, '<id@x.test>'],
    [202, '<id@x.test>'],
    [201, undefined],
    [201, 1],
    [201, ' '],
    [201, '<>'],
    [201, '<a> b'],
    [201, '<id>'],
    [201, 'id@x.test'],
    [201, '<id@@x.test>'],
    [201, `<id-${secret}@x.test>`],
    [201, `<${letter.to}>`],
    [201, `<id-${letter.to.toUpperCase()}.example>`],
    [201, '<id\u001b[31m@x.test>'],
    [201, '<id\u0000@x.test>'],
    [201, `<${'a'.repeat(192)}@x.test>`],
  ] as const)(
    'treats an unconfirmed HTTP %s response as ambiguous (case %#)',
    async (status, messageId) => {
      const result = provider(async () => json({ messageId }, status)).send(letter);
      await expect(result).rejects.toMatchObject({
        constructor: Error,
        message: 'Brevo HTTP ' + status,
      });
    },
  );

  it('does not expose malformed JSON', async () => {
    await expect(
      provider(async () => new Response(failure, { status: 201 })).send(letter),
    ).rejects.toThrow(/^Brevo HTTP 201$/);
  });
});

describe('file storage', () => {
  it('stores, reads, deletes by prefix and refuses traversal', async () => {
    const root = await mkdtemp(join(tmpdir(), 'wp-fs-'));
    const storage = new FsStorage(root);
    await storage.put('w1/a/b.txt', Buffer.from('x'));
    expect((await storage.get('w1/a/b.txt')).toString()).toBe('x');
    await storage.deletePrefix('w1');
    expect(await storage.exists('w1/a/b.txt')).toBe(false);
    await expect(storage.get('w1/a/b.txt')).rejects.toMatchObject({ code: 'not_found' });
    await expect(storage.put('../escape', Buffer.from('x'))).rejects.toThrow();
    await expect(storage.put('a/../../escape', Buffer.from('x'))).rejects.toThrow();
    await rm(root, { recursive: true });
  });
});
