import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { base62Encode } from './base62.js';

/** 128 bits need 22 base62 characters. */
export const LINK_TOKEN_LENGTH = 22;
export const LINK_TOKEN_PATTERN = /^[0-9A-Za-z]{22}$/;

/** Separates HMAC uses, so a token of one kind never verifies as another. */
export type TokenDomain = 'invite' | 'timeline' | 'consent' | 'unsubscribe';

export interface Keyring {
  currentVersion: number;
  keys: ReadonlyMap<number, string>;
}

/**
 * Accepts either one secret (version 1) or "3:newest,2:older". Old versions stay readable so
 * links issued before a rotation can still be shown to the couple.
 */
export function parseKeyring(value: string): Keyring {
  const keys = new Map<number, string>();
  const parts = value
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
  for (const part of parts) {
    const match = /^(\d+):(.+)$/.exec(part);
    if (match) keys.set(Number(match[1]), match[2]!);
    else if (parts.length === 1) keys.set(1, part);
    else throw new Error('Every key must be written as <version>:<secret>');
  }
  if (keys.size === 0) throw new Error('No signing key configured');
  return { currentVersion: Math.max(...keys.keys()), keys };
}

function keyFor(keyring: Keyring, version: number): string {
  const key = keyring.keys.get(version);
  if (!key) throw new Error(`Unknown key version ${version}`);
  return key;
}

function mac(keyring: Keyring, version: number, message: string): string {
  const digest = createHmac('sha256', keyFor(keyring, version)).update(message).digest();
  return base62Encode(digest.subarray(0, 16), LINK_TOKEN_LENGTH);
}

/** Re-derivable link token: the database stores only its hash. */
export function deriveLinkToken(
  keyring: Keyring,
  domain: TokenDomain,
  tokenId: string,
  generation: number,
  keyVersion: number = keyring.currentVersion,
): string {
  return mac(keyring, keyVersion, `${domain}:${tokenId}:${generation}`);
}

export const hashToken = (token: string): string =>
  createHash('sha256').update(token).digest('hex');

/** Opaque secret for sessions, e-mail links and team invites. */
export const randomSecret = (bytes = 32): string => randomBytes(bytes).toString('base64url');

/** Random base62 identifier for public URLs; 16 characters carry about 95 bits. */
export function randomPublicId(length = 16): string {
  let out = '';
  while (out.length < length) {
    for (const byte of randomBytes(length)) {
      // 248 = 4 * 62, rejecting the tail keeps the distribution uniform.
      if (byte < 248 && out.length < length) out += base62Encode(Uint8Array.of(byte % 62), 1);
    }
  }
  return out;
}

export function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

/** Self-contained link for one record: "<keyVersion>.<id>.<mac>". */
export function signRecordLink(keyring: Keyring, domain: TokenDomain, id: string): string {
  const version = keyring.currentVersion;
  return `${version}.${id}.${mac(keyring, version, `${domain}:${id}`)}`;
}

export function verifyRecordLink(
  keyring: Keyring,
  domain: TokenDomain,
  link: string,
): string | null {
  const match = /^(\d+)\.([A-Za-z0-9_-]{1,64})\.([0-9A-Za-z]{22})$/.exec(link);
  if (!match) return null;
  const [, version, id, signature] = match as unknown as [string, string, string, string];
  if (!keyring.keys.has(Number(version))) return null;
  return safeEqual(mac(keyring, Number(version), `${domain}:${id}`), signature) ? id : null;
}
