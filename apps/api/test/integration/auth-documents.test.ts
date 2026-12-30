import { LOCALES, type Locale } from '@wp/config/locales';
import { hashPassword } from '@wp/core/password';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Mailer } from '../../src/mail/mailer.js';
import { errorCode, startTestApp, type TestApp } from './harness.js';

vi.mock('@wp/core/password', { spy: true });

const pair = (locale: Locale) => ({
  termsVersion: `terms-${locale}`,
  termsUrl: `https://documents.test/${locale}/terms`,
  privacyVersion: `privacy-${locale}`,
  privacyUrl: `https://documents.test/${locale}/privacy`,
});
const documents = { uk: pair('uk'), pl: pair('pl'), en: pair('en') };
const acceptance = (locale: Locale) => {
  const { termsVersion, privacyVersion } = documents[locale];
  return { locale, termsVersion, privacyVersion };
};
const account = { name: 'Test Person', password: 'correct-horse-battery', locale: 'uk' };
const unrecorded = {
  termsVersion: null,
  termsAcceptedAt: null,
  termsAcceptedLocale: null,
  privacyNoticeVersion: null,
};

beforeEach(() => {
  vi.clearAllMocks();
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe('registration with documents off', () => {
  let t: TestApp;
  beforeEach(async () => {
    t = await startTestApp({ legalDocuments: documents });
    return () => t.close();
  });

  it('returns only the disabled state to anonymous callers', async () => {
    const reply = await t.client({ origin: null }).get('/auth/documents');
    expect(reply.status).toBe(200);
    expect(reply.headers.get('cache-control')).toBe('no-store');
    expect(reply.body).toEqual({ enabled: false });
  });

  it.each([
    ['legacy', undefined],
    ['stale', { ...acceptance('uk'), termsVersion: 'old' }],
    ['malformed', ['unexpected']],
    ['matching', acceptance('uk')],
  ] as const)('creates the account without a record for a %s request', async (name, value) => {
    const email = `${name}@example.test`;
    const reply = await t.client().post('/auth/register', { ...account, email, acceptance: value });
    expect(reply.status).toBe(201);
    expect(await t.db.user.findUniqueOrThrow({ where: { email } })).toMatchObject(unrecorded);
  });
});

describe('registration with documents on', () => {
  let t: TestApp;
  beforeEach(async () => {
    t = await startTestApp({
      env: { FEATURE_LEGAL_DOCUMENTS: 'on' },
      legalDocuments: documents,
    });
    return () => t.close();
  });

  it('publishes the current documents without caching', async () => {
    const reply = await t.client({ origin: null }).get('/auth/documents');
    expect(reply.status).toBe(200);
    expect(reply.headers.get('cache-control')).toBe('no-store');
    expect(reply.body).toEqual({ enabled: true, documents });
  });

  it.each(LOCALES)('records the %s versions and the server time at creation', async (locale) => {
    const email = `${locale}@example.test`;
    const before = Date.now();
    const reply = await t.client().post('/auth/register', {
      ...account,
      email,
      locale,
      acceptance: acceptance(locale),
      termsAcceptedAt: '2000-01-01T00:00:00Z',
    });
    const after = Date.now();
    expect(reply.status).toBe(201);
    expect(hashPassword).toHaveBeenCalledOnce();
    const user = await t.db.user.findUniqueOrThrow({ where: { email } });
    expect(user).toMatchObject({
      termsAcceptedLocale: locale,
      termsVersion: documents[locale].termsVersion,
      privacyNoticeVersion: documents[locale].privacyVersion,
    });
    expect(user.termsAcceptedAt!.getTime()).toBeGreaterThanOrEqual(before);
    expect(user.termsAcceptedAt!.getTime()).toBeLessThanOrEqual(after);
    expect(reply.headers.getSetCookie()).not.toHaveLength(0);
    await t.mailTo(email);
  });

  it.each([
    ['missing', undefined, 400, 'terms_required'],
    ['null', null, 400, 'terms_required'],
    ['terms', { ...acceptance('uk'), termsVersion: 'old' }, 409, 'documents_changed'],
    ['privacy', { ...acceptance('uk'), privacyVersion: 'old' }, 409, 'documents_changed'],
    ['locale', { ...acceptance('uk'), locale: 'pl' }, 409, 'documents_changed'],
    ['translation', acceptance('en'), 409, 'documents_changed'],
    ['malformed', { locale: 'uk' }, 409, 'documents_changed'],
  ] as const)(
    'rejects %s before hashing or creating anything',
    async (name, value, status, code) => {
      const email = `${name}@example.test`;
      const mail = vi.spyOn(t.app.get(Mailer), 'enqueue');
      const sessions = await t.db.session.count();
      const reply = await t
        .client()
        .post('/auth/register', { ...account, email, acceptance: value });
      expect([reply.status, errorCode(reply)]).toEqual([status, code]);
      expect(hashPassword).not.toHaveBeenCalled();
      expect(await t.db.user.findUnique({ where: { email } })).toBeNull();
      expect(await t.db.session.count()).toBe(sessions);
      expect(reply.headers.getSetCookie()).toEqual([]);
      expect(mail).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['unrecorded', unrecorded],
    [
      'recorded',
      {
        termsVersion: 'previous-terms',
        termsAcceptedAt: new Date('2024-06-01T10:00:00Z'),
        termsAcceptedLocale: 'en',
        privacyNoticeVersion: 'previous-privacy',
      },
    ],
  ] as const)(
    'keeps %s documents unchanged on sign-in and profile update',
    async (name, fields) => {
      const email = `${name}@example.test`;
      const client = t.client();
      await t.db.user.create({
        data: {
          email,
          name: account.name,
          passwordHash: await hashPassword(account.password),
          ...fields,
        },
      });
      const read = () => t.db.user.findUniqueOrThrow({ where: { email } });
      const login = await client.post<{ csrfToken: string }>('/auth/login', {
        email,
        password: account.password,
      });
      expect(login.status).toBe(200);
      client.csrf = login.body.csrfToken;
      expect(await read()).toMatchObject(fields);
      const profile = { name: 'Updated Name', locale: 'pl' };
      expect((await client.patch('/auth/me', profile)).status).toBe(200);
      expect(await read()).toMatchObject({ ...profile, ...fields });
    },
  );

  it('does not mark an existing account on a second registration', async () => {
    const email = 'existing@example.test';
    const user = await t.db.user.create({
      data: { email, name: account.name, passwordHash: await hashPassword(account.password) },
    });
    const mail = vi.spyOn(t.app.get(Mailer), 'enqueue');
    const reply = await t.client().post('/auth/register', {
      ...account,
      email,
      acceptance: acceptance('uk'),
    });
    expect([reply.status, errorCode(reply)]).toEqual([409, 'email_taken']);
    expect(await t.db.user.findUniqueOrThrow({ where: { id: user.id } })).toMatchObject(unrecorded);
    expect(reply.headers.getSetCookie()).toEqual([]);
    expect(mail).not.toHaveBeenCalled();
  });
});
