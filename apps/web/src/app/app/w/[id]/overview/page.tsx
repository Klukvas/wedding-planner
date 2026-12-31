import { getFeatures } from '@wp/config/features';
import type { Locale } from '@wp/config/locales';
import type { EventListDto } from '@wp/core/contracts/events';
import type { FeedDto } from '@wp/core/contracts/rsvp';
import type { OverviewDto } from '@wp/core/contracts/wedding';
import { todayIn } from '@wp/core/time';
import type { Metadata } from 'next';
import Link from 'next/link';
import { getLocale, getTranslations } from 'next-intl/server';
import { DisputeNotice } from '@/components/billing/dispute-notice';
import { eventName, localized } from '@/components/events/event-text';
import { Checklist, type ChecklistKey, type ChecklistStep } from '@/components/overview/checklist';
import { Latest } from '@/components/overview/latest';
import { LiveRefresh } from '@/components/overview/live-refresh';
import { Replies } from '@/components/overview/replies';
import { dayMonth } from '@/components/wedding/when';
import { Notice } from '@/components/ui/inline-error';
import { SectionHeading } from '@/components/ui/page-header';
import { daysBetween, longDateWithWeekday } from '@/lib/format';
import { visibleEntries, WEDDING_NAV, type NavKey } from '@/lib/nav';
import { apiGet } from '@/lib/server/api';
import { requireWedding } from '@/lib/server/session';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('nav'))('overview') };
}

/** Days before the reply date when the home page starts saying so. */
const DEADLINE_NOTICE_DAYS = 14;

export default async function OverviewPage({ params }: { params: Promise<{ id: string }> }) {
  const wedding = await requireWedding((await params).id);
  const base = `/app/w/${wedding.id}`;
  const [data, { events }, unread] = await Promise.all([
    apiGet<OverviewDto>(`/weddings/${wedding.id}/overview`),
    apiGet<EventListDto>(`/weddings/${wedding.id}/events`),
    // Only a count for the link: the page stands without it.
    wedding.access.guests
      ? apiGet<FeedDto>(`/weddings/${wedding.id}/feed?limit=1`)
          .then((feed) => feed.unread ?? 0)
          .catch(() => 0)
      : 0,
  ]);
  const t = await getTranslations('overview');
  const kinds = await getTranslations('events.kind');
  const locale = (await getLocale()) as Locale;
  const today = todayIn(wedding.timezone, new Date());
  const days = daysBetween(today, wedding.date);

  const ready = new Set<NavKey>(
    visibleEntries(WEDDING_NAV, { features: getFeatures(), access: wedding.access }).map(
      (entry) => entry.key,
    ),
  );
  const guests = ready.has('guests') ? `${base}/guests` : undefined;
  const settings = wedding.access.settings?.write ? `${base}/settings` : undefined;
  const writeGuests = Boolean(wedding.access.guests?.write);
  const { totals } = data;
  const named = data.events.map((event) => ({
    ...event,
    name: eventName(event, locale, (kind) => kinds(kind)),
  }));

  const step = (item: OverviewDto['checklist'][number]): ChecklistStep | null => {
    const { key, done } = item;
    const count = item.count ?? 0;
    const total = item.total ?? 0;
    const make = (detail: string, href?: string): ChecklistStep => ({
      key,
      done,
      title: t(`checklist.${key}.title`),
      action: t(`checklist.${key}.action`),
      detail,
      href,
    });
    const sections: Partial<Record<ChecklistKey, boolean>> = {
      guests: Boolean(guests),
      send: Boolean(guests),
      responses: Boolean(guests),
      seating: Boolean(wedding.access.seating),
    };
    if (sections[key] === false) return null;

    switch (key) {
      case 'events':
        return make(
          done ? t('checklist.events.done', { count: events.length }) : t('checklist.events.todo'),
          settings && `${settings}/events`,
        );
      case 'guests':
        return make(
          done
            ? t('checklist.guests.done', {
                guests: totals.guests,
                households: totals.households,
              })
            : t('checklist.guests.todo'),
          writeGuests && !done ? `${base}/guests` : guests,
        );
      case 'deadline':
        return make(
          data.rsvpDeadline
            ? t('checklist.deadline.done', { date: dayMonth(data.rsvpDeadline, locale) })
            : t('checklist.deadline.todo'),
          settings && `${settings}/wedding#deadline`,
        );
      case 'invitation':
        return make(
          t(done ? 'checklist.invitation.done' : 'checklist.invitation.todo'),
          ready.has('invitation') ? `${base}/invitation` : undefined,
        );
      case 'send':
        return make(
          total === 0
            ? t('checklist.send.empty')
            : done
              ? t('checklist.send.done')
              : t('checklist.send.todo', { count: total - count }),
          total === 0 ? undefined : ready.has('send') ? `${base}/send` : `${guests}?filter=notSent`,
        );
      case 'responses':
        return make(
          total === 0
            ? t('checklist.responses.empty')
            : t('checklist.responses.progress', { count, total }),
          total === 0 ? undefined : `${guests}?filter=pending`,
        );
      case 'seating':
        return make(
          total === 0
            ? t('checklist.seating.empty')
            : done
              ? t('checklist.seating.done')
              : t('checklist.seating.todo', { count: total - count }),
          ready.has('seating') ? `${base}/seating` : undefined,
        );
    }
  };
  const steps = data.checklist.map(step).filter((s): s is ChecklistStep => s !== null);

  const waiting = totals.households - totals.respondedHouseholds;
  const untilDeadline = data.rsvpDeadline ? daysBetween(today, data.rsvpDeadline) : null;
  const deadlineNear =
    data.rsvpDeadline !== null &&
    waiting > 0 &&
    days >= 0 &&
    (data.deadlinePassed || (untilDeadline ?? 0) <= DEADLINE_NOTICE_DAYS);

  return (
    <>
      {wedding.access.guests ? <LiveRefresh weddingId={wedding.id} /> : null}
      <header className="border-b border-line-strong pb-4 md:pb-6">
        <p className="mb-2 text-text-muted tabular-nums wrap-anywhere">
          {longDateWithWeekday(wedding.date, locale)} · {wedding.city}
        </p>
        <h1 className="font-display text-display-xl-mobile tracking-[-0.005em] lining-nums md:text-display-xl">
          {days > 0 ? t('countdown', { days }) : t(days === 0 ? 'today' : 'past')}
        </h1>
      </header>
      {wedding.archived ? <Notice className="mt-6">{t('archived')}</Notice> : null}
      {wedding.plan.key === 'couple_free' && wedding.access.billing ? (
        <DisputeNotice weddingId={wedding.id} />
      ) : null}
      {deadlineNear ? (
        <Notice
          tone={data.deadlinePassed ? 'warn' : 'info'}
          className="mt-6"
          action={
            guests ? (
              <Link
                href={`${guests}?filter=pending`}
                className="inline-flex items-center rounded-xs text-small font-medium underline underline-offset-3 max-md:min-h-11"
              >
                {t('deadline.see')}
              </Link>
            ) : null
          }
        >
          {t(data.deadlinePassed ? 'deadline.passed' : 'deadline.soon', {
            date: dayMonth(data.rsvpDeadline!, locale),
            count: waiting,
          })}
        </Notice>
      ) : null}

      <div className="mt-8 grid grid-cols-1 gap-x-14 gap-y-10 lg:grid-cols-[minmax(0,1fr)_360px]">
        <section aria-labelledby="checklist-title">
          <SectionHeading
            id="checklist-title"
            title={t('checklist.title')}
            aside={
              <span className="tabular-nums">
                {t('checklist.progress', {
                  done: steps.filter((s) => s.done).length,
                  total: steps.length,
                })}
              </span>
            }
          />
          <Checklist steps={steps} />
        </section>

        <div className="grid content-start gap-10">
          {named.length > 0 ? (
            <section aria-labelledby="replies-title">
              <SectionHeading
                id="replies-title"
                title={t('replies.title')}
                aside={
                  guests ? (
                    <Link
                      href={guests}
                      className="inline-flex items-center rounded-xs text-link underline decoration-link/40 underline-offset-3 hover:decoration-link max-md:min-h-11"
                    >
                      {t('replies.all')}
                    </Link>
                  ) : null
                }
              />
              <Replies events={named} guestsHref={guests ?? null} />
            </section>
          ) : null}
          {guests ? (
            <section aria-labelledby="latest-title">
              <SectionHeading
                id="latest-title"
                title={t('latest.title')}
                aside={
                  <Link
                    href={`${base}/overview/changes`}
                    className="inline-flex items-center gap-2 rounded-xs text-link underline decoration-link/40 underline-offset-3 hover:decoration-link max-md:min-h-11"
                  >
                    {t('latest.all')}
                    {unread > 0 ? (
                      <span className="rounded-pill bg-text px-2 text-caption whitespace-nowrap text-text-on-ink no-underline tabular-nums">
                        {t('latest.unread', { count: unread })}
                      </span>
                    ) : null}
                  </Link>
                }
              />
              <Latest
                entries={data.latest}
                timezone={wedding.timezone}
                guestsHref={guests}
                names={{
                  event: (id) => named.find((e) => e.eventId === id)?.name,
                  dish: (id) => {
                    const dish = events.flatMap((e) => e.menu).find((o) => o.id === id);
                    return dish && localized(dish.label, locale);
                  },
                }}
              />
            </section>
          ) : null}
        </div>
      </div>
    </>
  );
}
