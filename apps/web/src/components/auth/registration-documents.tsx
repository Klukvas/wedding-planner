'use client';

import type { Locale } from '@wp/config/locales';
import type { RegisterInput } from '@wp/core/contracts/auth';
import type { Acceptance, LegalDocumentsDto } from '@wp/core/contracts/legal-documents';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useEffect, useId, useRef, useState, useTransition } from 'react';
import { Button, TextLink } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { FieldError } from '@/components/ui/field';
import { InlineError } from '@/components/ui/inline-error';
import { UntilReady } from '@/components/ui/until-ready';
import { api, ApiError } from '@/lib/api/client';
import { focusInView, text } from './use-auth-form';

export function useRegistrationDocuments(documents: LegalDocumentsDto | null, locale: Locale) {
  const router = useRouter();
  const [loading, startTransition] = useTransition();
  const submitRef = useRef<HTMLButtonElement>(null);
  const [notice, setNotice] = useState<'documents_changed' | 'terms_required'>();
  const [accepted, setAccepted] = useState<Acceptance>();
  const shown = documents?.enabled ? documents.documents[locale] : null;
  if (
    accepted &&
    (accepted.locale !== locale ||
      accepted.termsVersion !== shown?.termsVersion ||
      accepted.privacyVersion !== shown?.privacyVersion)
  ) {
    setAccepted(undefined);
  }

  useEffect(() => {
    const restore = (event: PageTransitionEvent) => {
      if (event.persisted) setAccepted(undefined);
    };
    window.addEventListener('pageshow', restore);
    return () => window.removeEventListener('pageshow', restore);
  }, []);

  const refresh = () => startTransition(() => router.refresh());
  const blocked = documents === null || loading;
  const check = (data: FormData) =>
    shown && (!accepted || !data.has('terms')) ? 'termsRequired' : null;

  async function register(data: FormData) {
    if (blocked || check(data)) return false;
    try {
      await api('/auth/register', {
        method: 'POST',
        body: {
          name: text(data, 'name'),
          email: text(data, 'email'),
          password: text(data, 'password'),
          locale,
          ...(shown && { acceptance: accepted }),
        } satisfies RegisterInput,
      });
      return true;
    } catch (error) {
      // A tab opened with the switch off can also become stale.
      if (
        !(error instanceof ApiError) ||
        (error.code !== 'documents_changed' && error.code !== 'terms_required')
      ) {
        throw error;
      }
      setAccepted(undefined);
      setNotice(error.code);
      refresh();
      return false;
    }
  }

  function toggle(checked: boolean) {
    setNotice(undefined);
    setAccepted(
      checked && shown
        ? {
            locale,
            termsVersion: shown.termsVersion,
            privacyVersion: shown.privacyVersion,
          }
        : undefined,
    );
  }

  return {
    shown,
    submitRef,
    unavailable: documents === null,
    blocked,
    loading,
    refresh,
    notice,
    checked: Boolean(accepted),
    toggle,
    check,
    register,
  };
}

export function RegistrationDocuments({
  state,
  busy,
  error,
}: {
  state: ReturnType<typeof useRegistrationDocuments>;
  busy: boolean;
  error?: string;
}) {
  const t = useTranslations('auth.register');
  const common = useTranslations('common');
  const errors = useTranslations('auth.errors');
  const errorId = useId();
  const { shown, unavailable, loading, refresh, notice, checked, toggle, submitRef } = state;
  const noticeRef = useRef<HTMLDivElement>(null);
  const termsRef = useRef<HTMLAnchorElement>(null);
  const retryRef = useRef<HTMLButtonElement>(null);
  const wasLoading = useRef(false);
  useEffect(() => {
    // Only this form's refresh starts the transition. The switch may now be off.
    if (wasLoading.current && !loading) {
      focusInView(noticeRef.current ?? termsRef.current ?? retryRef.current ?? submitRef.current);
    }
    wasLoading.current = loading;
  }, [loading, submitRef]);

  if (unavailable) {
    return (
      <InlineError
        action={
          <Button ref={retryRef} className="min-h-11" loading={loading} onClick={refresh}>
            {common('retry')}
          </Button>
        }
      >
        {t('documentsUnavailable')}
      </InlineError>
    );
  }

  if (!shown) return null;

  const link = {
    target: '_blank',
    rel: 'noopener noreferrer',
    referrerPolicy: 'no-referrer',
    className: 'min-h-11 wrap-anywhere',
  } as const;
  return (
    <div className="grid min-w-0">
      {notice && !loading && !error ? (
        <InlineError ref={noticeRef}>
          {notice === 'documents_changed' ? t('documentsChanged') : errors('termsRequired')}
        </InlineError>
      ) : null}
      <div className="flex flex-wrap gap-x-4">
        <TextLink {...link} ref={termsRef} href={shown.termsUrl}>
          {t('terms')}
        </TextLink>
        <TextLink {...link} href={shown.privacyUrl}>
          {t('privacy')}
        </TextLink>
      </div>
      <UntilReady>
        <Checkbox
          name="terms"
          className="min-h-11"
          label={t('acceptTerms')}
          autoComplete="off"
          required
          disabled={busy || loading}
          checked={checked}
          onChange={(event) => toggle(event.currentTarget.checked)}
          invalid={Boolean(error)}
          aria-describedby={error ? errorId : undefined}
        />
      </UntilReady>
      {error ? <FieldError id={errorId}>{error}</FieldError> : null}
    </div>
  );
}
