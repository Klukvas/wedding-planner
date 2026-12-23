import { isLocale, type Locale } from '@wp/config/locales';
import { webOrigin } from '@wp/config/runtime';
import type { GuestSessionDto } from '@wp/core/contracts/invites';
import type { PublicWeddingDto } from '@wp/core/contracts/rsvp';
import type { ErrorBody } from '@wp/core/errors';
import { LOCALE_COOKIE } from '@wp/core/http';
import { LINK_TOKEN_LENGTH } from '@wp/core/tokens';
import { NextResponse, type NextRequest } from 'next/server';
import { negotiateLocale } from '@/i18n/locale';
import { apiGet, apiRequest } from '@/lib/server/api';

export const dynamic = 'force-dynamic';

/** Relative, so the redirect stays on whatever host the guest used. */
function seeOther(path: string): NextResponse {
  return new NextResponse(null, {
    status: 303,
    headers: { location: path, 'cache-control': 'no-store' },
  });
}

async function preferredLocale(
  request: NextRequest,
  session: GuestSessionDto,
): Promise<Locale | null> {
  if (isLocale(request.cookies.get(LOCALE_COOKIE)?.value)) return null;
  try {
    const wedding = await apiGet<PublicWeddingDto>(`/public/weddings/${session.publicId}`);
    if (session.locale !== wedding.defaultLocale) return session.locale;
    const browser = negotiateLocale(undefined, request.headers.get('accept-language'));
    return wedding.locales.includes(browser) ? browser : wedding.defaultLocale;
  } catch {
    // The language is a comfort; the page resolves it again anyway.
    return null;
  }
}

/**
 * Exchanges the personal link for a guest session and drops the token from the address bar.
 * Nothing here logs: the path is the secret.
 */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ token: string }> },
): Promise<NextResponse> {
  const { token } = await params;
  // Messengers like to glue punctuation to a pasted link.
  const clean = token.replace(/[^0-9A-Za-z]/g, '');
  if (clean.length !== LINK_TOKEN_LENGTH) return seeOther('/g/status/unknown');
  try {
    const response = await apiRequest('/public/guest-sessions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token: clean }),
    });
    if (!response.ok) {
      const body = (await response.json().catch(() => null)) as ErrorBody | null;
      const code = body?.error.code;
      const reason =
        code === 'link_revoked'
          ? 'revoked'
          : code === 'token_invalid' || code === 'validation_failed'
            ? 'unknown'
            : code === 'rate_limited'
              ? 'busy'
              : 'unavailable';
      return seeOther(`/g/status/${reason}`);
    }
    const session = (await response.json()) as GuestSessionDto;
    const redirect = seeOther(`/g/${session.publicId}`);
    for (const cookie of response.headers.getSetCookie()) {
      redirect.headers.append('set-cookie', cookie);
    }
    const locale = await preferredLocale(request, session);
    if (locale) {
      const secure = webOrigin().startsWith('https:') ? '; Secure' : '';
      redirect.headers.append(
        'set-cookie',
        `${LOCALE_COOKIE}=${locale}; Path=/; Max-Age=31536000; SameSite=Lax${secure}`,
      );
    }
    return redirect;
  } catch {
    return seeOther('/g/status/unavailable');
  }
}
