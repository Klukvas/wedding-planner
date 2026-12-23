import { INTERNAL_AUTH_HEADER, INTERNAL_IP_HEADER } from '@wp/config/runtime';
import { safeEqual } from '@wp/core/tokens';
import type { Request } from 'express';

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
    if (ip) return ip;
  }
  return request.socket.remoteAddress ?? 'unknown';
}
