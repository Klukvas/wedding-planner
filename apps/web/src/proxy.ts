import { isLocale } from '@wp/config/locales';
import { apiInternalUrl, webOrigin } from '@wp/config/runtime';
import { LOCALE_COOKIE, SESSION_COOKIE } from '@wp/core/http';
import { NextResponse, type NextRequest } from 'next/server';
import { LOCALE_HEADER, negotiateLocale } from './i18n/locale';
import { internalHeaders } from './lib/security/forwarding';
import {
  contentSecurityPolicy,
  needsSession,
  pageHeaders,
  PATH_HEADER,
} from './lib/security/headers';

export function proxy(request: NextRequest): NextResponse {
  const { pathname, search } = request.nextUrl;
  const requestHeaders = new Headers(request.headers);
  for (const [name, value] of Object.entries(
    internalHeaders(request.headers.get('x-forwarded-for')),
  )) {
    requestHeaders.set(name, value);
  }

  // Resolved here, at run time, so one build serves any environment.
  if (pathname.startsWith('/api/')) {
    return NextResponse.rewrite(new URL(`${pathname}${search}`, apiInternalUrl()), {
      request: { headers: requestHeaders },
    });
  }

  const segment = pathname.split('/')[1];
  const locale = isLocale(segment)
    ? segment
    : negotiateLocale(
        request.cookies.get(LOCALE_COOKIE)?.value,
        request.headers.get('accept-language'),
      );
  const https = webOrigin().startsWith('https:');

  if (pathname === '/') {
    const target = request.nextUrl.clone();
    target.pathname = `/${locale}`;
    return NextResponse.redirect(target, 307);
  }

  // An early, real redirect: once a loading screen has streamed there is no status left to set.
  // Whether the session is still valid is checked when the page renders.
  if (
    needsSession(pathname) &&
    !request.cookies.has(SESSION_COOKIE) &&
    !request.cookies.has(`__Host-${SESSION_COOKIE}`)
  ) {
    const target = request.nextUrl.clone();
    target.pathname = '/login';
    target.search = `?next=${encodeURIComponent(pathname + search)}`;
    return NextResponse.redirect(target, 307);
  }

  const nonce = Buffer.from(crypto.randomUUID()).toString('base64');
  const csp = contentSecurityPolicy({
    nonce,
    https,
    isDev: process.env.NODE_ENV === 'development',
  });
  // Next reads the nonce for its own scripts from the request's policy header.
  requestHeaders.set('content-security-policy', csp);
  requestHeaders.set('x-nonce', nonce);
  requestHeaders.set(LOCALE_HEADER, locale);
  requestHeaders.set(PATH_HEADER, pathname + search);

  const response = NextResponse.next({ request: { headers: requestHeaders } });
  response.headers.set('Content-Security-Policy', csp);
  for (const [name, value] of Object.entries(pageHeaders(pathname, https))) {
    response.headers.set(name, value);
  }
  return response;
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico|fonts/).*)'],
};
