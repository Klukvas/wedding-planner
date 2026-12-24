import { getBrand } from '@wp/config/brand';
import { webOrigin } from '@wp/config/runtime';
import { getTranslations } from 'next-intl/server';
import { NextResponse } from 'next/server';
import { eventInstants, icsFile } from '@/components/invitation/calendar';
import { eventLocation, eventTitle } from '@/components/invitation/event-details';
import { guestLocale, loadGuest } from '@/components/invitation/guest-data';

export const dynamic = 'force-dynamic';

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ publicId: string; eventId: string }> },
): Promise<NextResponse> {
  const { publicId, eventId } = await params;
  const load = await loadGuest(publicId);
  const view = load.state === 'guest' ? load.view : null;
  const event = view?.events.find((entry) => entry.id === eventId);
  if (!view || !event) {
    return new NextResponse(null, { status: 303, headers: { location: `/g/${publicId}` } });
  }
  const { wedding } = view;
  const locale = await guestLocale({ ...wedding, preferred: view.locale });
  const t = await getTranslations({ locale, namespace: 'invitation' });
  const body = icsFile(
    {
      uid: `${event.id}@${getBrand().domain}`,
      title: t('calendarSummary', {
        event: eventTitle(event, locale, wedding.defaultLocale, t),
        first: wedding.partner1Name,
        second: wedding.partner2Name,
      }),
      ...eventInstants(event, wedding.timezone),
      location: eventLocation(event),
      url: `${webOrigin()}/g/${publicId}`,
    },
    new Date(),
  );
  return new NextResponse(body, {
    headers: {
      'content-type': 'text/calendar; charset=utf-8',
      'content-disposition': 'attachment; filename="wedding.ics"',
      'cache-control': 'no-store',
    },
  });
}
