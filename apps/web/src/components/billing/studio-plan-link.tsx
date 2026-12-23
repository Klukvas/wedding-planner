'use client';

import { useTranslations } from 'next-intl';
import { TextLink } from '@/components/ui/button';
import type { StudioSection } from './origin';

/** Beside the sentence that says what the studio's plan does not include. */
export function StudioPlanLink({ from }: { from: StudioSection }) {
  const t = useTranslations('nav');
  return <TextLink href={`/studio/billing?from=${from}`}>{t('billing')}</TextLink>;
}
