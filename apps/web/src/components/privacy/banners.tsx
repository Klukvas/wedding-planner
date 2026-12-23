import 'server-only';
import type { Locale } from '@wp/config/locales';
import type { AccountPrivacyDto, WeddingPrivacyDto } from '@wp/core/contracts/privacy';
import { todayIn } from '@wp/core/time';
import { getLocale, getTranslations } from 'next-intl/server';
import { TextLink } from '@/components/ui/button';
import { Notice } from '@/components/ui/inline-error';
import { longDate } from '@/lib/format';
import { apiGet } from '@/lib/server/api';

// A banner is a reminder: a failure to load it must not take the page down with it.
const quietly = <T,>(path: string) => apiGet<T>(path).catch(() => null);

/** Said above every page while the account is on its way out. */
export async function AccountDeletionBanner() {
  const state = await quietly<AccountPrivacyDto>('/privacy/account');
  if (!state?.deletion) return null;
  const t = await getTranslations('privacy.banner');
  const locale = (await getLocale()) as Locale;
  return (
    <Notice
      tone="warn"
      role="status"
      className="mb-6"
      action={<TextLink href="/app/account">{t('manage')}</TextLink>}
    >
      {t('account', { date: longDate(state.deletion.executeAt.slice(0, 10), locale) })}
    </Notice>
  );
}

/** A scheduled deletion, or else the coming removal of contacts and diet notes. */
export async function WeddingPrivacyBanner({
  weddingId,
  timeZone,
}: {
  weddingId: string;
  timeZone: string;
}) {
  const state = await quietly<WeddingPrivacyDto>(`/weddings/${weddingId}/privacy`);
  if (!state) return null;
  const { deletion, retention } = state;
  const noticed = retention.noticeSentAt !== null && retention.purgedAt === null;
  if (!deletion && !noticed) return null;
  const t = await getTranslations('privacy.banner');
  const locale = (await getLocale()) as Locale;
  return (
    <Notice
      tone="warn"
      role="status"
      className="mb-6"
      action={
        <TextLink href={`/app/w/${weddingId}/settings/wedding`}>
          {t(deletion ? 'manage' : 'download')}
        </TextLink>
      }
    >
      {deletion
        ? t('wedding', {
            date: longDate(todayIn(timeZone, new Date(deletion.executeAt)), locale),
          })
        : t('retention', { date: longDate(retention.date, locale) })}
    </Notice>
  );
}
