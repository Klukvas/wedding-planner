import { LIMITS } from '@wp/config/limits';
import type { Locale } from '@wp/config/locales';
import { getTranslations } from 'next-intl/server';
import { sales } from '@/lib/server/sales';
import { plan } from './site';

export type QuestionKey =
  'free' | 'guests' | 'languages' | 'planner' | 'diet' | 'after' | 'pay' | 'lapse' | 'unlink';

/** Days differ between answers only in name: both come from the same studio grace period. */
export async function questions(locale: Locale, keys: readonly QuestionKey[]) {
  const t = await getTranslations({ locale, namespace: 'landing' });
  const { plans, full, salesEnabled, state } = await sales();
  const answer = (key: QuestionKey) => {
    if (key === 'planner' && !salesEnabled)
      return t(state === 'down' ? 'studios.unknown' : 'faq.plannerClosed');
    if (key === 'pay' && state !== 'on')
      return t(state === 'off' ? 'pricing.closed' : full ? 'faq.payOnce' : 'pricing.unavailable');
    return t(`faq.items.${key}.a`, values);
  };
  const values = {
    tables: plan('couple_free', plans).limits.maxTables ?? 0,
    guests: LIMITS.maxGuestsPerWedding,
    months: LIMITS.retentionMonths,
    days: LIMITS.studioGraceDaysAfterWedding,
  };
  return keys.map((key) => ({
    key,
    q: t(`faq.items.${key}.q`),
    a: answer(key),
  }));
}
