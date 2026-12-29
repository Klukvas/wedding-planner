import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { GuestsService } from '../../src/modules/guests/guests.service.js';
import { addHousehold, couple, ok, type Fixture } from './fixtures.js';
import { startTestApp, type TestApp } from './harness.js';
import { studio } from './studio-fixtures.js';

let t: TestApp;
let f: Fixture;
let log = '';
beforeAll(async () => {
  t = await startTestApp({
    env: { LOG_LEVEL: 'info' },
    log: (line) => {
      log += line;
    },
  });
  f = await couple(t, `log-${crypto.randomUUID()}@example.test`);
});
afterAll(() => t.close());

// Letters only, so phone masking cannot hide a leak by accident.
const mark = (name: string) => `Zqx${name}Mark`;
const markers: string[] = [];
const m = (name: string) => {
  const value = mark(name);
  markers.push(value);
  return value;
};
const phone = '+380 67 004 51 23';
const email = (name: string) => `${m(name).toLowerCase()}@example.test`;
// Phone digits in the local part must not leave the rest of the address behind.
const phoneEmail = (name: string) => `${m(name).toLowerCase()}.0670045123@example.test`;
const q = (params: Record<string, string>) => `?${new URLSearchParams(params)}`;

it('keeps search text, tokens, names, phones and e-mails out of the API log', async () => {
  const { client, base } = f;
  await addHousehold(f, {
    phone: '+380670045123',
    guests: [{ firstName: m('Guestname'), lastName: m('Lastname') }],
  });
  log = '';

  // The guest list and each of its text filters, plus every other filter.
  const cyrillic = `Марко${m('Search')}`;
  await ok(client.get(`${base}/guests${q({ search: cyrillic })}`));
  await ok(client.get(`${base}/guests${q({ search: phone })}`));
  await ok(client.get(`${base}/guests${q({ group: m('Group'), tag: m('Tag') })}`));
  await ok(
    client.get(
      `${base}/guests${q({
        search: m('Combined'),
        status: 'invited',
        age: 'children',
        side: 'both',
        transfer: 'true',
        lodging: 'false',
        plusOne: 'true',
        sent: 'false',
        opened: 'false',
        responded: 'false',
        deleted: 'false',
      })}`,
    ),
  );
  // A validation error on a list filter.
  await client.get(`${base}/guests${q({ status: m('Badstatus'), search: m('Invalid') })}`);

  // Other lists with a text filter.
  const s = await studio(t);
  await s.client.get(`${s.base}/weddings${q({ q: m('Dashboard') })}`);
  // The export answers with a file, which the JSON client cannot parse.
  await s.client.get(`${s.base}/weddings/export${q({ q: m('Export') })}`).catch(() => undefined);

  // The public finder: the slug in the path and the guest name in the body.
  const anon = t.client();
  await anon.get(`/public/finder/${m('Finderslug')}`);
  await anon.post(`/public/finder/${m('Finderslug2')}/search`, { q: m('Findername') });

  // Accounts: e-mail and tokens travel in the body.
  const user = t.client();
  await user.post('/auth/register', {
    email: email('Signup'),
    password: m('Signuppassword'),
    name: m('Signupname'),
    locale: 'uk',
  });
  await t.client().post('/auth/login', { email: email('Signup'), password: m('Wrongpassword') });
  await t.client().post('/auth/login', { email: email('Nobody'), password: m('Nopassword') });
  await t.client().post('/auth/forgot', { email: email('Forgot') });
  await t.client().post('/auth/reset', {
    token: m('Resettokenvaluelong'),
    password: m('Resetpassword'),
  });
  await t.client().post('/auth/verify', { token: m('Verifytokenvaluelong') });
  await t.client().post('/public/guest-sessions', { token: m('Invitetokenbody') });
  await t.client().post('/team-invites/preview', { token: m('Jointokenbody') });

  // Links that carry a token in the path.
  for (const path of [
    `/public/timeline-shares/${m('Sharetoken')}`,
    `/public/unsubscribe/${m('Unsubtoken')}`,
    `/i/${m('Invitepath')}`,
    `/t/${m('Timelinepath')}`,
    `/join/${m('Joinpath')}`,
    `/consent/${m('Consentpath')}`,
    `/verify/${m('Verifypath')}`,
    `/reset/${m('Resetpath')}`,
    `/public/invite-links/${m('Invitelinkpath')}`,
  ])
    await anon.get(path);
  await anon.post(`/public/unsubscribe/${m('Unsubpost')}`, {});
  await anon.post(`/public/unsubscribe/${m('Resub')}/resubscribe`, {});

  // A signed download link.
  await client.get(
    `${base}/exports/${crypto.randomUUID()}/download${q({ expires: '9999999999', signature: m('Signature') })}`,
  );

  // A Referer with a query and a token in its path.
  await client.request('GET', `${base}/guests`, undefined, {
    referer: `${t.config.webOrigin}/i/${m('Refererpath')}?search=${m('Referersearch')}&token=${m('Referertoken')}`,
  });

  // A malformed JSON body and an unknown route with a marker in the query.
  await client.request('POST', `${base}/households`, `{"note":"${m('Malformed')}"`);
  await anon.get(`/no-such-route${q({ x: m('Unknownquery'), search: m('Unknownsearch') })}`);

  // Proof the log is captured: request lines for each kind of route are present.
  for (const line of [
    `${base}/guests`,
    '/api/v1/auth/login',
    '/api/v1/auth/reset',
    '/api/v1/public/finder/',
    '/api/v1/public/timeline-shares/',
    '/api/v1/public/unsubscribe/',
    '/download',
    '/api/v1/no-such-route',
  ])
    expect(log).toContain(line);

  expectNoPrivateText();
});

function expectNoPrivateText() {
  const leaks = [...new Set(markers)].filter(
    (value) =>
      log.includes(value) ||
      log.toLowerCase().includes(value.toLowerCase()) ||
      log.includes(encodeURIComponent(value)),
  );
  expect(leaks).toEqual([]);
  for (const value of ['Марко', encodeURIComponent('Марко'), '0045123', '004 51 23'])
    expect(log).not.toContain(value);
  // A real address ends in a letter domain; package versions in stack paths (pino-http@11.0.0) do not.
  expect(log.match(/[\w.+-]+@[\w-]+(?:\.[\w-]+)*\.[a-z]{2,}\b/gi) ?? []).toEqual([]);
  expect(log).not.toMatch(/%40/i);
  // A half-masked address keeps its domain or its at sign next to the mask.
  expect(log).not.toContain('example.test');
  expect(log).not.toMatch(/(?:@|%40)\[(?:redacted|address)\]|\[(?:redacted|address)\](?:@|%40)/i);
}

// Error messages stay in the log for diagnosis, so a name in free text is not recognised there.
it('masks the phone and e-mail quoted by an unhandled error and drops database values', async () => {
  log = '';
  // A fixed stack keeps the check independent of the test runner's install paths.
  const frames = (error: Error) =>
    Object.assign(error, {
      stack: `Error: ${error.message}\n    at list (/app/dist/guests.js:1:1)`,
    });
  // Shaped like a Postgres error, whose message quotes the row that failed.
  const database = Object.assign(
    frames(new Error(`duplicate key (name)=(${m('Databasename')}) ${phone} ${email('Database')}`)),
    { severity: 'ERROR', code: '23505', detail: m('Databasedetail') },
  );
  const spy = vi
    .spyOn(t.app.get(GuestsService), 'list')
    .mockRejectedValueOnce(
      frames(new Error(`Guest ${phone} ${email('Thrown')} ${phoneEmail('Thrownphone')} not found`)),
    )
    .mockRejectedValueOnce(database);
  const failed = await f.client.get(`${f.base}/guests`);
  const failedInDatabase = await f.client.get(`${f.base}/guests`);
  spy.mockRestore();
  expect([failed.status, failedInDatabase.status]).toEqual([500, 500]);
  expect(log).toContain('"statusCode":500');
  expect(log).toContain('Unhandled error');
  expect(log).toContain('"message":"Guest [redacted] [address] [address] not found"');
  expect(log).toContain('"message":"Database error","code":"23505"');
  expectNoPrivateText();
});

it('keeps free text in the path of an unknown route as it was sent', async () => {
  log = '';
  const marker = mark('Unknownpath');
  await t.client().get(`/no-such-route/${marker}`);
  // Documents the current behaviour: only the known token-bearing routes are masked.
  const urls = log
    .split('\n')
    .filter((line) => line.includes('no-such-route'))
    .map((line) => (JSON.parse(line) as { req?: { url?: string } }).req?.url);
  expect(urls).toEqual([`/api/v1/no-such-route/${marker}`]);
});
