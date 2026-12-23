import type { Locale } from '@wp/config/locales';
import type { FeedEntryDto } from '@wp/core/contracts/rsvp';
import Link from 'next/link';
import { getLocale, getTranslations } from 'next-intl/server';
import { when } from '@/components/wedding/when';
import { describeChanges, type ChangeNames } from './changes';

const LINES = 3;

export async function Latest({
  entries,
  names,
  timezone,
  guestsHref,
}: {
  entries: readonly FeedEntryDto[];
  names: ChangeNames;
  timezone: string;
  guestsHref: string;
}) {
  const t = await getTranslations('overview.latest');
  const changes = await getTranslations('guests.changes');
  const locale = (await getLocale()) as Locale;
  const shown = entries
    .map((entry) => ({
      entry,
      lines: describeChanges(entry, (key, values) => changes(key as 'message', values), names),
    }))
    .filter((item) => item.lines.length > 0)
    .slice(0, 6);
  if (shown.length === 0)
    return <p className="border-t border-line py-3 text-text-muted">{t('empty')}</p>;
  return (
    <ul className="border-t border-line">
      {shown.map(({ entry, lines }) => (
        <li key={entry.seq} className="border-b border-line">
          <Link
            href={`${guestsHref}?household=${entry.householdId}`}
            className="block py-3 -outline-offset-2 transition-colors hover:bg-surface"
          >
            <span className="block font-medium wrap-anywhere">{entry.householdName}</span>
            {lines.slice(0, LINES).map((line, index) => (
              <span key={index} className="block text-small text-text-secondary wrap-anywhere">
                {line}
              </span>
            ))}
            {lines.length > LINES ? (
              <span className="block text-small text-text-muted">
                {t('more', { count: lines.length - LINES })}
              </span>
            ) : null}
            <span className="mt-0.5 block text-caption text-text-muted tabular-nums">
              {when(entry.createdAt, locale, timezone)}
              {entry.actorType === 'guest' ? '' : ` · ${t('byTeam')}`}
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}
