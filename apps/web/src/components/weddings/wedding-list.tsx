import type { Locale } from '@wp/config/locales';
import type { WeddingSummaryDto } from '@wp/core/contracts/wedding';
import { todayIn } from '@wp/core/time';
import { ChevronRight } from 'lucide-react';
import Link from 'next/link';
import { getLocale, getTranslations } from 'next-intl/server';
import { Monogram } from '@/components/ui/avatar';
import { Badge } from '@/components/ui/badge';
import { daysBetween, longDate } from '@/lib/format';

export async function WeddingList({
  weddings,
  showRole = true,
}: {
  weddings: readonly WeddingSummaryDto[];
  showRole?: boolean;
}) {
  const t = await getTranslations('overview.list');
  const common = await getTranslations('common');
  const locale = (await getLocale()) as Locale;
  const now = new Date();
  return (
    <ul className="border-t border-line-strong">
      {weddings.map((wedding) => {
        const days = daysBetween(todayIn(wedding.timezone, now), wedding.date);
        return (
          <li key={wedding.id} className="border-b border-line">
            <Link
              href={`/app/w/${wedding.id}/overview`}
              className="flex min-h-19 items-center gap-4 py-3 transition-colors hover:bg-surface md:px-3"
            >
              <Monogram
                names={[wedding.partner1Name, wedding.partner2Name]}
                connector={common('and')}
              />
              <span className="min-w-0 flex-1">
                <span className="block text-body-touch font-medium break-words">
                  {wedding.partner1Name} {common('and')} {wedding.partner2Name}
                </span>
                <span className="block text-small text-text-muted tabular-nums">
                  {longDate(wedding.date, locale)} · {wedding.city}
                </span>
              </span>
              <span className="flex flex-col items-end gap-1 md:flex-row md:items-center md:gap-4">
                <span className="text-small text-text-secondary tabular-nums">
                  {days > 0 ? t('daysLeft', { days }) : t(days === 0 ? 'today' : 'past')}
                </span>
                {showRole ? <Badge>{t(wedding.role)}</Badge> : null}
              </span>
              <ChevronRight size={16} aria-hidden="true" className="text-text-muted" />
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
