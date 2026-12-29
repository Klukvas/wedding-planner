// Clients of the measured stack: a signed-in browser-like client, raw requests whose body can be
// sent slowly, a probe that keeps asking like an ordinary visitor, and tallies of every answer.
import assert from 'node:assert/strict';
import { lookup } from 'node:dns/promises';
import { readFile } from 'node:fs/promises';
import { request as httpsRequest } from 'node:https';
import { BlockList, isIP } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { apiBase, httpsPort, mailBase, origin } from './stack.mjs';

export function client() {
  const cookies = new Map();
  /** What a browser of this account sends with each request. */
  function identity() {
    const headers = { origin, cookie: [...cookies].map(([k, v]) => k + '=' + v).join('; ') };
    for (const [key, value] of cookies) {
      if (key.endsWith('wp_csrf') || key.includes('wp_gc_')) headers['x-csrf-token'] = value;
    }
    return headers;
  }
  async function request(method, path, data, { raw = false } = {}) {
    const headers = identity();
    let body = data;
    if (data && !(data instanceof FormData)) {
      headers['content-type'] = 'application/json';
      body = JSON.stringify(data);
    }
    const base = path.startsWith('/api/') ? apiBase : origin;
    const response = await fetch(base + path, { method, headers, body, redirect: 'error' });
    if (raw) return response;
    if (!response.ok) {
      const error = await response.json().catch(() => null);
      throw new Error([method, path.split('?')[0], response.status, error?.error?.code].join(' '));
    }
    for (const cookie of response.headers.getSetCookie()) {
      const [pair] = cookie.split(';');
      cookies.set(pair.slice(0, pair.indexOf('=')), pair.slice(pair.indexOf('=') + 1));
    }
    return response;
  }
  async function api(method, path, data) {
    const text = await (await request(method, '/api/v1' + path, data)).text();
    return text ? JSON.parse(text) : null;
  }
  async function send(method, path) {
    const result = await request(method, '/api/v1' + path);
    return { body: () => result.bytes() };
  }
  /** The status and error code, whatever they are. */
  async function attempt(method, path, data) {
    const response = await request(method, '/api/v1' + path, data, { raw: true });
    const reply = await response.json().catch(() => null);
    return reply?.error?.code ? response.status + ' ' + reply.error.code : String(response.status);
  }
  return { api, send, request, attempt, identity };
}

export async function verify(email, api) {
  const basic = (await readFile(process.env.ENV_FILE, 'utf8')).match(/^GATE_BASIC=(.+)$/m)[1];
  async function mail(path) {
    const response = await fetch(mailBase + '/mail/api/v1/' + path, {
      headers: { authorization: 'Basic ' + basic },
    });
    assert.equal(response.status, 200, 'Mailpit');
    return response.json();
  }
  for (let i = 0; i < 60; i++) {
    const { messages } = await mail('messages');
    const found = messages.find((m) => m.To.some((to) => to.Address === email));
    if (found) {
      const message = await mail('message/' + found.ID);
      const token = (message.Text + ' ' + message.HTML).match(/verify\?token=([\w-]+)/)?.[1];
      assert.ok(token, 'Missing verification link');
      return api('POST', '/auth/verify', { token });
    }
    await delay(500);
  }
  throw new Error('Verification did not reach Mailpit');
}

/** Counts of answers, keyed "status code", "status", or the error that ended the request. */
export function tally() {
  const counts = {};
  return {
    counts,
    add(key) {
      counts[key] = (counts[key] ?? 0) + 1;
    },
  };
}

export async function together(n, request) {
  const { counts, add } = tally();
  const started = Date.now();
  await Promise.all(
    Array.from({ length: n }, async (_, i) => {
      try {
        add(await request(i));
      } catch (error) {
        add(error.cause?.code ?? error.code ?? error.name);
      }
    }),
  );
  return { codes: counts, ms: Date.now() - started };
}

// The tool sends slow and parallel bodies, so it must never be pointed at someone else's server.
const local = new BlockList();
for (const [net, prefix] of [
  ['127.0.0.0', 8],
  ['10.0.0.0', 8],
  ['172.16.0.0', 12],
  ['192.168.0.0', 16],
]) {
  local.addSubnet(net, prefix, 'ipv4');
}
local.addAddress('::1', 'ipv6');
local.addSubnet('fc00::', 7, 'ipv6');

const isLocal = (address) => local.check(address, isIP(address) === 6 ? 'ipv6' : 'ipv4');

/** Host and port to connect to: a .localhost name, or an address every name resolves to. */
export async function localEdge(value) {
  const at = value.lastIndexOf(':');
  const host = value.slice(0, at).replace(/^\[(.*)\]$/, '$1');
  const port = Number(value.slice(at + 1));
  const refuse = (why) => {
    throw new Error(
      `MEASURE_EDGE=${value}: ${why}. Use localhost, a .localhost name, or a loopback or private address.`,
    );
  };
  if (at < 1 || !Number.isInteger(port) || port < 1 || port > 65535) refuse('expected host:port');
  if (host === 'localhost' || host.endsWith('.localhost')) return { host, port };
  if (isIP(host)) return isLocal(host) ? { host, port } : refuse('not a local address');
  const addresses = await lookup(host, { all: true }).catch(() =>
    refuse('the name does not resolve'),
  );
  if (!addresses.every(({ address }) => isLocal(address))) refuse('the name resolves outside');
  // The address that was checked, so a second lookup cannot lead elsewhere.
  return { host: addresses[0].address, port };
}

// Caddy, as the host or a container on the stack's network (caddy:443) reaches it. The
// certificate is for localhost, which the client asks for by name.
const edge = await localEdge(process.env.MEASURE_EDGE ?? 'localhost:' + httpsPort);

const answerKey = (status, body) => {
  let code;
  try {
    code = JSON.parse(body)?.error?.code;
  } catch {
    // Not the API's JSON error: only the status counts.
  }
  return code ? status + ' ' + code : String(status);
};

/** The next piece of a body sent at `rate` bytes a second, ten pieces a second. */
function pieces({ body, size, rate }) {
  const length = body ? body.length : size;
  const piece = Math.max(1, Math.round(rate / 10));
  let at = 0;
  return () => {
    const n = Math.min(piece, length - at);
    const chunk = body ? body.subarray(at, at + n) : Buffer.alloc(n, 0x20);
    at += n;
    return chunk;
  };
}

/**
 * One request over a connection of its own. The body is a Buffer, or `size` bytes of filler;
 * with `rate` it is sent at that many bytes a second. Ends at the answer, at a failure, or after
 * `timeout` ms. The answer counts even when the server closes while the body is still being sent.
 */
export function send({ method = 'POST', path, headers = {}, body, size, rate, timeout = 60_000 }) {
  const started = Date.now();
  const length = body ? body.length : size;
  let done = false,
    bytes = 0,
    pump,
    limit,
    outgoing;
  return new Promise((resolve) => {
    const finish = (key) => {
      if (done) return;
      done = true;
      clearTimeout(limit);
      clearInterval(pump);
      outgoing.destroy();
      resolve({ key, ms: Date.now() - started, bytes });
    };
    outgoing = httpsRequest({
      host: edge.host,
      port: edge.port,
      servername: 'localhost',
      method,
      path,
      agent: false,
      headers: {
        host: 'localhost:' + httpsPort,
        origin,
        ...(length === undefined ? {} : { 'content-length': length }),
        ...headers,
      },
    });
    outgoing.on('response', (response) => {
      const chunks = [];
      response.on('data', (chunk) => {
        bytes += chunk.length;
        if (chunks.length < 64) chunks.push(chunk);
      });
      response.on('end', () => finish(answerKey(response.statusCode, Buffer.concat(chunks))));
      response.on('error', () => finish(String(response.statusCode)));
    });
    outgoing.on('error', (error) => finish(error.code ?? error.name));
    limit = setTimeout(() => finish('open at ' + timeout / 1000 + ' s'), timeout);
    if (!length) return outgoing.end();
    if (!rate) return outgoing.end(body ?? Buffer.alloc(size, 0x20));
    const next = pieces({ body, size, rate });
    pump = setInterval(() => {
      const chunk = next();
      if (chunk.length) outgoing.write(chunk);
      else {
        clearInterval(pump);
        outgoing.end();
      }
    }, 100);
  });
}

/** A multipart body as a browser builds it, so that it can be sent at a chosen speed. */
export function multipart(fields, file, name, type) {
  const boundary = '----measure' + Date.now().toString(16);
  const parts = Object.entries(fields).map(
    ([key, value]) =>
      `--${boundary}\r\nContent-Disposition: form-data; name="${key}"\r\n\r\n${value}\r\n`,
  );
  const head = `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: ${type}\r\n\r\n`;
  return {
    type: 'multipart/form-data; boundary=' + boundary,
    body: Buffer.concat([
      Buffer.from(parts.join('') + head),
      file,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]),
  };
}

export const percentile = (values, p) => {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)];
};

/**
 * Asks for the health address and a page every `every` ms, each over a new connection, as a new
 * visitor would. Unanswered requests do not hold back the next ones.
 */
export function startProbe({ every = 250, page = '/en', timeout = 10_000 } = {}) {
  const targets = { health: '/api/v1/health', page };
  const times = { health: [], page: [] };
  const errors = { health: tally(), page: tally() };
  const pending = new Set();
  const timer = setInterval(() => {
    for (const [name, path] of Object.entries(targets)) {
      const asked = send({ method: 'GET', path, timeout }).then(({ key, ms }) => {
        times[name].push(ms);
        if (key !== '200') errors[name].add(key);
      });
      pending.add(asked);
      asked.finally(() => pending.delete(asked));
    }
  }, every);
  return async function stop() {
    clearInterval(timer);
    await Promise.all(pending);
    const summary = (name) => ({
      n: times[name].length,
      p50: percentile(times[name], 50),
      p95: percentile(times[name], 95),
      errors: errors[name].counts,
    });
    return { health: summary('health'), page: summary('page') };
  };
}
