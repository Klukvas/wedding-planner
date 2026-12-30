import { execFileSync, spawnSync } from 'node:child_process';
import { get } from 'node:https';
import { setTimeout as delay } from 'node:timers/promises';

const [name, role, port, marker] = process.argv.slice(2);
const host = 'logs.test';
const studio = 'studio.logs.test';
const expected = [];
const encode = (text) => [...text].map((c) => '%' + c.charCodeAt(0).toString(16)).join('');
const query = [
  'search',
  'group',
  'tag',
  'q',
  'subdomain',
  'domain',
  'signature',
  'unknown',
  'search',
  '%73earch',
  'token',
  'code',
  'key',
  'ids',
  'expires',
  'checkout',
  'studio',
  'from',
].map((key, index) => `${key}=${marker}${index}`);
query.push(`next=%2Fjoin%2F${encode(marker)}nested`, `other=${encode(encode(marker))}`);

function request(path, servername, authorization) {
  const options = {
    host: '127.0.0.1',
    port,
    servername,
    rejectUnauthorized: false,
    agent: false,
    path: path + '?' + query.join('&'),
    headers: {
      Host: servername,
      Referer: `https://${host}/i/${marker}referer`,
      Cookie: `session=${marker}session`,
      Authorization: authorization ?? `Bearer ${marker}auth`,
      'Creem-Signature': marker + 'signature',
      'X-Csrf-Token': marker + 'csrf',
      'X-Wp-Internal': marker + 'internal',
    },
  };
  return new Promise((resolve, reject) => {
    const req = get(options, (res) => {
      res.resume();
      res.on('end', () => resolve(res));
    });
    req.setTimeout(15000, () => req.destroy(new Error('timeout')));
    req.on('error', reject);
  });
}

async function probe(path, status, uri = path, server = host, authorization) {
  const res = await request(path, server, authorization);
  if (res.statusCode !== status) throw new Error('unexpected status');
  if (status === 303 && res.headers.location !== '/join/' + marker + 'location') {
    throw new Error('missing redirect');
  }
  if (status === 200 && !res.headers['set-cookie']?.[0].includes(marker)) {
    throw new Error('missing cookie');
  }
  expected.push({ uri, status, server });
}

async function exercise() {
  // The internal certificate may not be ready when Docker publishes the port.
  for (let attempt = 0; ; attempt++) {
    try {
      await probe('/api/v1/guests', 200);
      break;
    } catch (error) {
      if (attempt === 49) throw error;
      await delay(100);
    }
  }
  if (role === 'control') return;
  await probe('/redirect', 303, '/redirect', studio);
  await probe('/denied', 401);
  await probe('/failure', 500);
  if (role === 'stand') {
    await probe('/mail/', 401);
    await probe('/mail/', 200, '/mail/', host, 'Basic dGVzdDp0ZXN0');
  }
  const paths = [
    '/i/',
    '/t/',
    '/g/',
    '/find/',
    '/unsubscribe/',
    '/consent/',
    '/verify/',
    '/reset/',
    '/join/',
    '/app/checkout/',
    '/api/v1/billing/fake/checkouts/',
    '/api/v1/guest/',
    '/api/v1/public/weddings/',
    '/api/v1/public/brand/',
    '/api/v1/public/brand-logos/',
    '/api/v1/public/invite-links/',
    '/api/v1/public/finder/',
    '/api/v1/public/timeline-shares/',
    '/api/v1/public/unsubscribe/',
    '/JOIN/',
  ];
  for (const [index, prefix] of paths.entries()) {
    await probe(prefix + marker + 'link' + index, 200, prefix);
  }
  // www only redirects, and its log is cut before the token like every other.
  await probe('/i/' + marker + 'www', 308, '/i/', 'www.' + host);
  // So does a stand's old name.
  if (role === 'stand') await probe('/i/' + marker + 'old', 308, '/i/', 'old.' + host);
  await probe('/api/v1/public/finder/' + marker + 'slug/search', 200, '/api/v1/public/finder/');
  await probe('/api/v1/guest/' + marker + '/media/' + marker + '/photo', 200, '/api/v1/guest/');
  await probe('/g/' + encode(marker), 200, '');
  const odd = ['/%69/', '/i%2F', '/%256aoin/', '/i//', '/i/../', '/join;v/'];
  for (const [index, prefix] of odd.entries()) {
    await probe(prefix + marker + 'odd' + index, 200, '');
  }
  execFileSync('docker', ['stop', name + '-upstream'], { stdio: 'pipe' });
  await probe('/join/' + marker + 'broken', 502, '/join/');
}

function leaked(log) {
  // Decode even when an unrelated percent escape elsewhere in the log is malformed.
  for (let depth = 0; depth <= 3; depth++) {
    if (log.includes(marker)) return true;
    log = log.replace(/%([a-f\d]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
  }
  return false;
}

function checkLogs() {
  const { stdout, stderr, status } = spawnSync('docker', ['logs', name + '-' + role], {
    encoding: 'utf8',
  });
  if (status !== 0) throw new Error('logs unavailable');
  const log = stdout + '\n' + stderr;
  const records = log
    .split('\n')
    .filter((line) => line.startsWith('{'))
    .map((line) => JSON.parse(line));
  const access = records.filter((r) => r.logger?.startsWith('http.log.access'));
  if (access.length !== expected.length) throw new Error('missing access records');
  if (role === 'control') {
    if (!leaked(log) || !access[0].request.uri.includes(marker)) throw new Error('control failed');
    return;
  }
  if (leaked(log)) throw new Error('marker found');
  const errors = records.filter((r) => r.logger === 'http.log.error');
  for (const { uri, status, server } of expected) {
    const match = (r) =>
      r.status === status &&
      r.request?.uri === uri &&
      r.request.host === server &&
      !r.request.headers &&
      !r.resp_headers;
    const index = access.findIndex(match);
    if (index < 0) throw new Error('missing filtered access record');
    access.splice(index, 1);
    if (status === 502 && !errors.some(match)) throw new Error('missing filtered error record');
  }
}

await exercise();
checkLogs();
