'use client';

import { useTranslations } from 'next-intl';
import { TextLink } from '@/components/ui/button';
import type { StudioSection } from './origin';
import { SalesNotice, useSalesNotice } from './sales-notice';

/** Beside the sentence that says what the studio's plan does not include. */
export function StudioPlanLink({ from }: { from: StudioSection }) {
  const t = useTranslations('nav');
  const notice = useSalesNotice();
  if (notice) return <SalesNotice>{notice}</SalesNotice>;
  return <TextLink href={`/studio/billing?from=${from}`}>{t('billing')}</TextLink>;
}
