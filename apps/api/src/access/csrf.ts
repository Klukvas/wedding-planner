import { createHmac } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { CSRF_HEADER } from '@wp/core/http';
import { safeEqual } from '@wp/core/tokens';
import type { Request } from 'express';
import type { AppConfig } from '../config/env.js';
import { CONFIG } from '../infra/tokens.js';

export { CSRF_HEADER };

@Injectable()
export class Csrf {
  constructor(@Inject(CONFIG) private readonly config: AppConfig) {}

  /** Bound to the session, so a token planted by an attacker does not match. */
  token(kind: 'user' | 'guest', sessionId: string): string {
    return createHmac('sha256', this.config.appSecret)
      .update(`csrf:${kind}:${sessionId}`)
      .digest('base64url');
  }

  matches(request: Request, kind: 'user' | 'guest', sessionId: string): boolean {
    const header = request.headers[CSRF_HEADER];
    return typeof header === 'string' && safeEqual(header, this.token(kind, sessionId));
  }

  /** The canonical origin, configured extras and studio subdomains of the brand domain. */
  isAllowedOrigin(origin: string | undefined): boolean {
    if (!origin) return false;
    const { webOrigin, extraOrigins, brand } = this.config;
    if (origin === webOrigin || extraOrigins.includes(origin)) return true;
    try {
      const url = new URL(origin);
      const web = new URL(webOrigin);
      // The default domain counts only on a stack that itself runs on localhost, same port.
      if (brand.domain === 'localhost' && (web.hostname !== 'localhost' || url.port !== web.port)) {
        return false;
      }
      const label = url.hostname.slice(0, -(brand.domain.length + 1));
      return (
        url.origin === origin &&
        url.protocol === web.protocol &&
        url.hostname.endsWith(`.${brand.domain}`) &&
        /^[a-z0-9-]+$/.test(label)
      );
    } catch {
      return false;
    }
  }
}
