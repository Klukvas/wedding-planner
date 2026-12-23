import { isLocale } from '@wp/config/locales';
import { webOrigin } from '@wp/config/runtime';
import { LOCALE_COOKIE } from '@wp/core/http';
import { NextResponse, type NextRequest } from 'next/server';
import { PUBLIC_ID } from '@/components/invitation/guest-data';

/** The language switch without script. */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ publicId: string; locale: string }> },
): Promise<NextResponse> {
  const { publicId, locale } = await params;
  if (!PUBLIC_ID.test(publicId) || !isLocale(locale)) {
    return new NextResponse(null, { status: 404 });
  }
  const back = request.nextUrl.searchParams.get('back') === 'rsvp' ? '/rsvp' : '';
  const response = new NextResponse(null, {
    status: 303,
    headers: { location: `/g/${publicId}${back}` },
  });
  response.cookies.set(LOCALE_COOKIE, locale, {
    path: '/',
    maxAge: 31_536_000,
    sameSite: 'lax',
    secure: webOrigin().startsWith('https:'),
  });
  return response;
}
