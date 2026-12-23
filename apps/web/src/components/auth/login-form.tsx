'use client';

import type { MeResponse } from '@wp/core/contracts/auth';
import { useTranslations } from 'next-intl';
import { Button, TextLink } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { InlineError } from '@/components/ui/inline-error';
import { Input, PasswordInput } from '@/components/ui/input';
import { useHydrated } from '@/components/ui/use-media-query';
import { api } from '@/lib/api/client';
import { hasLocaleCookie, setLocaleCookie } from '@/lib/locale-cookie';
import { checkEmail, checkPassword } from '@/lib/validation';
import { AuthHeading } from './auth-heading';
import { text, useAuthForm } from './use-auth-form';

export function LoginForm({ next }: { next: string | null }) {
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
      // A language picked in this browser stays; otherwise the profile's one applies.
      if (!hasLocaleCookie()) setLocaleCookie(me.user.locale);
      window.location.assign(next ?? '/app');
    },
    focusOnFailure: 'password',
  });

  return (
    <>
      <AuthHeading title={t('login.title')} lead={t('login.lead')} />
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
      <p className="mt-6 flex flex-wrap items-center justify-center gap-x-2 text-text-muted">
        {t('login.noAccount')}
        <TextLink href="/register">{t('login.register')}</TextLink>
      </p>
    </>
  );
}
