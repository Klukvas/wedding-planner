import type { Locale } from '@wp/config/locales';
import type { WeddingBillingDto } from '@wp/core/contracts/billing';
import { getLocale, getTranslations } from 'next-intl/server';
import { TextLink } from '@/components/ui/button';
import { Notice } from '@/components/ui/inline-error';
import { formatAmount } from '@/lib/format';
import { apiGet } from '@/lib/server/api';

/** A dispute switches the Full plan off with nobody pressing anything, so the home page says so. */
export async function DisputeNotice({ weddingId }: { weddingId: string }) {
  // A reminder: the page stands without it.
  const billing = await apiGet<WeddingBillingDto>(`/weddings/${weddingId}/billing`).catch(
    () => null,
  );
  const lost = billing?.payments.find((payment) => payment.status === 'disputed');
  if (!lost) return null;
  const t = await getTranslations('billing');
  const locale = (await getLocale()) as Locale;
  return (
    <Notice
      tone="warn"
      role="status"
      className="mt-6"
      action={<TextLink href={`/app/w/${weddingId}/billing`}>{t('title')}</TextLink>}
    >
      {t('notice.disputed', { price: formatAmount(lost.amountMinor, lost.currency, locale) })}
    </Notice>
  );
}
