'use client';

import type { TimelineEntryDto, PublicRoleEntryDto } from '@wp/core/contracts/timeline';
import { Printer } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { cx } from '@/components/ui/cx';
import { Notice } from '@/components/ui/inline-error';

export interface PublicEvent {
  name: string;
  date: string;
  /** "Kyiv, GMT+3" */
  zone: string;
  offsetMinutes: number;
  items: (TimelineEntryDto | PublicRoleEntryDto)[];
}

const HOUR = 3_600_000;

/** When an item is over: after its duration, else when the next one starts. */
function endOf(items: PublicEvent['items'], i: number): number {
  const item = items[i]!;
  const start = Date.parse(item.startsAt);
  if (item.durationMin) return start + item.durationMin * 60_000;
  const next = items.slice(i + 1).find((other) => Date.parse(other.startsAt) > start);
  return next ? Date.parse(next.startsAt) : start + HOUR;
}

/** The items running now and the one after them, as `event:item` keys. */
function position(events: PublicEvent[], now: number) {
  const current = new Set<string>();
  let next: { key: string; at: number } | null = null;
  events.forEach((event, e) => {
    event.items.forEach((item, i) => {
      const at = Date.parse(item.startsAt);
      if (at <= now && now < endOf(event.items, i)) current.add(`${e}:${i}`);
      // "Next" means today, not a ceremony months away.
      else if (at > now && at - now < 18 * HOUR && (!next || at < next.at)) {
        next = { key: `${e}:${i}`, at };
      }
    });
  });
  return { current, next: (next as { key: string } | null)?.key ?? null };
}

/** null on the server and on first paint: the viewer's clock is not known there. */
function useNow(): number | null {
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    const tick = () => setNow(Date.now());
    tick();
    const timer = setInterval(tick, 30_000);
    document.addEventListener('visibilitychange', tick);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', tick);
    };
  }, []);
  return now;
}

export function PublicPlan({ events, print = true }: { events: PublicEvent[]; print?: boolean }) {
  const t = useTranslations('timeline');
  const now = useNow();
  const { current, next } =
    now === null ? { current: new Set<string>(), next: null } : position(events, now);
  const otherZone =
    now !== null &&
    events.some(
      (event) =>
        event.items[0] &&
        -new Date(event.items[0].startsAt).getTimezoneOffset() !== event.offsetMinutes,
    );
  const summary = [...current, ...(next ? [next] : [])].map((key) => {
    const [e, i] = key.split(':').map(Number) as [number, number];
    return { key, item: events[e]!.items[i]!, isNext: key === next };
  });

  return (
    <div className="grid grid-cols-1 gap-8">
      {otherZone ? <Notice className="print:hidden">{t('public.otherZone')}</Notice> : null}

      {summary.length > 0 ? (
        <nav aria-label={t('public.nowLabel')} className="print:hidden">
          <ul className="grid grid-cols-1 gap-1">
            {summary.map(({ key, item, isNext }) => (
              <li key={key}>
                <a
                  href={`#item-${key}`}
                  className={cx(
                    'flex min-h-11 items-center gap-3 rounded-m border px-3 py-2',
                    isNext ? 'border-line-strong' : 'border-accent bg-accent-soft',
                  )}
                >
                  <span className="shrink-0 text-caption font-medium uppercase">
                    {isNext ? t('public.next') : t('public.now')}
                  </span>
                  <span className="shrink-0 font-medium tabular-nums">{item.startTime}</span>
                  <span className="min-w-0 break-words">{item.title}</span>
                </a>
              </li>
            ))}
          </ul>
        </nav>
      ) : null}

      {events.map((event, e) => (
        <section key={e} aria-labelledby={`event-${e}`}>
          <h2 id={`event-${e}`} className="font-display text-display-s break-words">
            {event.name}
          </h2>
          <p className="mb-2 text-small text-text-muted">
            {event.date} · {t('zone', { zone: event.zone })}
          </p>
          {event.items.length === 0 ? (
            <p className="border-t border-line-strong py-3 text-text-muted">{t('public.empty')}</p>
          ) : (
            <ol className="divide-y divide-line border-y border-line-strong">
              {event.items.map((item, i) => {
                const key = `${e}:${i}`;
                const running = current.has(key);
                return (
                  <li
                    key={key}
                    id={`item-${key}`}
                    aria-current={running ? 'time' : undefined}
                    className={cx(
                      'grid scroll-mt-4 break-inside-avoid grid-cols-[4.5rem_minmax(0,1fr)] gap-x-3 px-2 py-3',
                      running && 'bg-accent-soft shadow-[inset_3px_0_0_var(--color-accent)]',
                    )}
                  >
                    <div className="tabular-nums">
                      <p className="text-display-s font-medium">{item.startTime}</p>
                      {item.durationMin ? (
                        <p className="text-caption text-text-secondary">
                          {t('duration', {
                            hours: Math.floor(item.durationMin / 60),
                            minutes: item.durationMin % 60,
                          })}
                        </p>
                      ) : null}
                      {item.dayOffset > 0 ? (
                        <p className="text-caption text-text-secondary">{t('nextDay')}</p>
                      ) : null}
                    </div>
                    <div className="min-w-0">
                      {running ? <Badge tone="ok">{t('public.now')}</Badge> : null}
                      <h3 className="text-body-touch font-medium break-words">{item.title}</h3>
                      {item.description ? (
                        <p className="break-words whitespace-pre-line text-text-secondary">
                          {item.description}
                        </p>
                      ) : null}
                      {item.location || item.responsible ? (
                        <p className="text-small break-words text-text-secondary">
                          {[item.location, item.responsible].filter(Boolean).join(' · ')}
                        </p>
                      ) : null}
                    </div>
                  </li>
                );
              })}
            </ol>
          )}
        </section>
      ))}

      {print ? <PrintPlan /> : null}
    </div>
  );
}

export function PrintPlan() {
  const t = useTranslations('timeline');
  return (
    <Button
      icon={Printer}
      size="lg"
      className="justify-self-start print:hidden"
      onClick={() => window.print()}
    >
      {t('public.print')}
    </Button>
  );
}
