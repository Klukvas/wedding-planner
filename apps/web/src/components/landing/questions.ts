import { LIMITS } from '@wp/config/limits';
import type { Locale } from '@wp/config/locales';
import { getTranslations } from 'next-intl/server';
import { plan } from './site';
import { soldPlans } from './sold';

export type QuestionKey =
  'free' | 'guests' | 'languages' | 'planner' | 'diet' | 'after' | 'pay' | 'lapse' | 'unlink';

/** Days differ between answers only in name: both come from the same studio grace period. */
export async function questions(locale: Locale, keys: readonly QuestionKey[]) {
  const t = await getTranslations({ locale, namespace: 'landing.faq' });
  const values = {
    tables: plan('couple_free', await soldPlans()).limits.maxTables ?? 0,
    guests: LIMITS.maxGuestsPerWedding,
    months: LIMITS.retentionMonths,
    days: LIMITS.studioGraceDaysAfterWedding,
  };
  return keys.map((key) => ({
    key,
    q: t(`items.${key}.q`),
    a: t(`items.${key}.a`, values),
  }));
}
