'use client';

import { useTranslations } from 'next-intl';
import { useCallback } from 'react';
import { ApiError } from '../api/error';

/** The sentence from errors.json for whatever a request threw. */
export function useErrorText(): (error: unknown) => string {
  const t = useTranslations('errors');
  return useCallback(
    (error: unknown) => {
      const code = error instanceof ApiError ? error.code : 'internal_error';
      return t.has(code) ? t(code) : t('internal_error');
    },
    [t],
  );
}
