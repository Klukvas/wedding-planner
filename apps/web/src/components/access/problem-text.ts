'use client';

import { useTranslations } from 'next-intl';
import { useCallback } from 'react';
import { useSalesNotice } from '@/components/billing/sales-notice';
import { ApiError } from '@/lib/api/error';
import { useErrorText } from '@/lib/query/use-error-text';

interface Details {
  reason?: string;
  name?: string;
}

/**
 * The general sentences speak to a couple about their plan. Team and studio refusals name the
 * actual reason (access.problems.*) and fall back to the general one.
 */
export function useProblemText(): (error: unknown) => string {
  const t = useTranslations('access.problems');
  const general = useErrorText();
  const notice = useSalesNotice();
  return useCallback(
    (error: unknown) => {
      if (!(error instanceof ApiError)) return general(error);
      const fields = Array.isArray(error.details)
        ? (error.details as { message?: string }[]).map((d) => d.message)
        : [];
      const details = (Array.isArray(error.details) ? {} : (error.details ?? {})) as Details;
      const keys = [
        details.reason && `${error.code}.${details.reason}`,
        details.name && `${error.code}.${details.name}`,
        ...fields.map((field) => field && `${error.code}.${field}`),
        `${error.code}.other`,
      ];
      const key = keys.find((candidate) => candidate && t.has(candidate));
      if (!key && notice && error.code === 'plan_limit_reached') return t('limitClosed');
      return key ? t(key) : general(error);
    },
    [t, general, notice],
  );
}
