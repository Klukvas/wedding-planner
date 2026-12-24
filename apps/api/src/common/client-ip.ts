import { INTERNAL_AUTH_HEADER, INTERNAL_IP_HEADER } from '@wp/config/runtime';
import { safeEqual } from '@wp/core/tokens';
import type { Request } from 'express';
import { isIPv6 } from 'node:net';

/**
 * One subscriber usually owns a whole IPv6 /64, so limits count the prefix; IPv4 carried
 * inside IPv6 counts as that IPv4 address.
 */
export function normalizeIp(address: string): string {
  const bare = address.split('%')[0]!;
  if (!isIPv6(bare)) return bare;
  // The URL parser yields the canonical form, with any dotted tail turned into hex groups.
  const canonical = new URL(`http://[${bare}]`).hostname.slice(1, -1);
  const [head = '', tail] = canonical.split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const gap = tail === undefined ? 0 : 8 - left.length - right.length;
  const groups = [...left, ...Array<string>(gap).fill('0'), ...right];
  if (groups.slice(0, 5).every((group) => group === '0') && groups[5] === 'ffff') {
    const [high, low] = groups.slice(6).map((group) => parseInt(group, 16)) as [number, number];
    return [high >> 8, high & 255, low >> 8, low & 255].join('.');
  }
  return `${groups.slice(0, 4).join(':')}::/64`;
}

/**
 * The address of the browser as reported by the web server, trusted only when the request
 * carries the shared internal secret; otherwise the address of the direct peer.
 */
export function clientIp(request: Request, internalSecret: string): string {
  const auth = request.headers[INTERNAL_AUTH_HEADER];
  const forwarded = request.headers[INTERNAL_IP_HEADER];
  if (
    typeof auth === 'string' &&
    typeof forwarded === 'string' &&
    safeEqual(auth, internalSecret)
  ) {
    const ip = forwarded.trim().slice(0, 64);
    if (ip) return normalizeIp(ip);
  }
  return normalizeIp(request.socket.remoteAddress ?? 'unknown');
}
