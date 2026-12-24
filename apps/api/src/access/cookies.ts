import { Inject, Injectable } from '@nestjs/common';
import { CSRF_COOKIE, guestCookie, guestCsrfCookie, SESSION_COOKIE } from '@wp/core/http';
import { parseCookie } from 'cookie';
import type { CookieOptions, Request, Response } from 'express';
import type { AppConfig } from '../config/env.js';
import { CONFIG } from '../infra/tokens.js';

export { CSRF_COOKIE, guestCookie, guestCsrfCookie, SESSION_COOKIE };

/** With secure cookies every name gets the __Host- prefix: no domain, no subdomain spoofing. */
@Injectable()
export class Cookies {
  constructor(@Inject(CONFIG) private readonly config: AppConfig) {}

  name(base: string): string {
    return this.config.cookieSecure ? `__Host-${base}` : base;
  }

  read(request: Request, base: string): string | undefined {
    const header = request.headers.cookie;
    return header ? parseCookie(header)[this.name(base)] : undefined;
  }

  private options(httpOnly: boolean): CookieOptions {
    return { httpOnly, secure: this.config.cookieSecure, sameSite: 'lax', path: '/' };
  }

  /** httpOnly=false only for CSRF tokens, which page scripts have to echo in a header. */
  set(response: Response, base: string, value: string, expires: Date, httpOnly = true): void {
    response.cookie(this.name(base), value, { ...this.options(httpOnly), expires });
  }

  clear(response: Response, base: string, httpOnly = true): void {
    response.clearCookie(this.name(base), this.options(httpOnly));
  }
}
