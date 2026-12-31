'use client';

import { LIMITS } from '@wp/config/limits';
import type { Locale } from '@wp/config/locales';
import type { MeResponse } from '@wp/core/contracts/auth';
import type { LegalDocumentsDto } from '@wp/core/contracts/legal-documents';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import {
  RegistrationDocuments,
  useRegistrationDocuments,
} from '@/components/auth/registration-documents';
import { registrationOpen } from '@/components/auth/registration-sales';
import { text, useAuthForm } from '@/components/auth/use-auth-form';
import { Button, TextLink } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { InlineError } from '@/components/ui/inline-error';
import { Input, PasswordInput } from '@/components/ui/input';
import { useHydrated } from '@/components/ui/use-media-query';
import { api } from '@/lib/api/client';
import { hasLocaleCookie, setLocaleCookie } from '@/lib/locale-cookie';
import { checkEmail, checkNewPassword, checkPassword, checkRequired } from '@/lib/validation';

interface RegistrationProps {
  documents: LegalDocumentsDto | null;
  onClosed?: () => void;
}

/**
 * Sign-in and sign-up in place: the invitation secret stays in this page's address and never
 * travels through a return parameter.
 */
export function AccountForms(props: RegistrationProps) {
  const t = useTranslations('access.join');
  const [mode, setMode] = useState<'register' | 'login'>('register');
  return (
    <div className="grid gap-4">
      {mode === 'register' ? <RegisterFields {...props} /> : <LoginFields />}
      <p className="flex flex-wrap items-center justify-center gap-x-2 text-text-muted">
        {t(mode === 'register' ? 'haveAccount' : 'noAccount')}
        <Button
          variant="quiet"
          size="sm"
          className="!text-link underline decoration-link/40 underline-offset-3 hover:decoration-link"
          onClick={() => setMode(mode === 'register' ? 'login' : 'register')}
        >
          {t(mode === 'register' ? 'signIn' : 'create')}
        </Button>
      </p>
    </div>
  );
}

function RegisterFields({ documents, onClosed }: RegistrationProps) {
  const t = useTranslations('auth');
  const locale = useLocale() as Locale;
  const hydrated = useHydrated();
  const legal = useRegistrationDocuments(documents, locale);
  const { submitRef } = legal;
  const { formProps, field, failure, failureRef, busy, setBusy } = useAuthForm({
    revealInvalidField: Boolean(legal.shown),
    check: (data) => ({
      name: checkRequired(text(data, 'name'), 'nameRequired'),
      email: checkEmail(text(data, 'email')),
      password: checkNewPassword(text(data, 'password')),
      terms: legal.check(data),
    }),
    send: async (data) => {
      if (onClosed && !(await registrationOpen())) return onClosed();
      if (!(await legal.register(data))) return setBusy(false);
      setLocaleCookie(locale);
      window.location.reload();
    },
  });
  return (
    <form {...formProps}>
      {failure ? (
        <InlineError ref={legal.shown ? failureRef : undefined}>{failure.text}</InlineError>
      ) : null}
      <Field label={t('register.name')} {...field('name')}>
        <Input name="name" autoComplete="name" maxLength={80} />
      </Field>
      <Field label={t('email')} {...field('email')}>
        <Input
          name="email"
          type="email"
          inputMode="email"
          autoComplete="email"
          autoCapitalize="none"
          spellCheck={false}
        />
      </Field>
      <Field
        label={t('password')}
        hint={t('passwordHint', { min: LIMITS.passwordMinLength })}
        {...field('password')}
      >
        <PasswordInput
          name="password"
          autoComplete="new-password"
          maxLength={LIMITS.passwordMaxLength}
        />
      </Field>
      <RegistrationDocuments state={legal} busy={busy} {...field('terms')} />
      <Button
        ref={submitRef}
        type="submit"
        variant="primary"
        size="lg"
        block
        loading={busy}
        disabled={!hydrated || legal.blocked}
      >
        {t('register.submit')}
      </Button>
    </form>
  );
}

function LoginFields() {
  const t = useTranslations('auth');
  const hydrated = useHydrated();
  const { formProps, field, failure, busy } = useAuthForm({
    check: (data) => ({
      email: checkEmail(text(data, 'email')),
      password: checkPassword(text(data, 'password')),
    }),
    send: async (data) => {
      const me = await api<MeResponse>('/auth/login', {
        method: 'POST',
        body: { email: text(data, 'email'), password: text(data, 'password') },
      });
      if (!hasLocaleCookie()) setLocaleCookie(me.user.locale);
      window.location.reload();
    },
    focusOnFailure: 'password',
  });
  return (
    <form {...formProps}>
      {failure ? <InlineError>{failure.text}</InlineError> : null}
      <Field label={t('email')} {...field('email')}>
        <Input
          name="email"
          type="email"
          inputMode="email"
          autoComplete="username"
          autoCapitalize="none"
          spellCheck={false}
        />
      </Field>
      <Field
        label={t('password')}
        {...field('password')}
        aside={
          <TextLink href="/forgot" className="max-md:-my-3">
            {t('login.forgot')}
          </TextLink>
        }
      >
        <PasswordInput name="password" autoComplete="current-password" />
      </Field>
      <Button type="submit" variant="primary" size="lg" block loading={busy} disabled={!hydrated}>
        {t('login.submit')}
      </Button>
    </form>
  );
}
