'use client';

import { LIMITS } from '@wp/config/limits';
import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';
import { Button, TextLink } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { InlineError } from '@/components/ui/inline-error';
import { Input } from '@/components/ui/input';
import { useHydrated } from '@/components/ui/use-media-query';
import { api } from '@/lib/api/client';
import { checkEmail } from '@/lib/validation';
import { AuthHeading } from './auth-heading';
import { text, useAuthForm } from './use-auth-form';

export function ForgotForm() {
  const t = useTranslations('auth');
  const hydrated = useHydrated();
  const [sentTo, setSentTo] = useState<string | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const { formProps, field, failure, busy, setBusy } = useAuthForm({
    check: (data) => ({ email: checkEmail(text(data, 'email')) }),
    send: async (data) => {
      const email = text(data, 'email').trim();
      await api('/auth/forgot', { method: 'POST', body: { email } });
      setSentTo(email);
      setBusy(false);
    },
    focusOnFailure: 'email',
  });
  // The form is gone; move the reader to what replaced it.
  useEffect(() => {
    if (sentTo) heading.current?.focus();
  }, [sentTo]);

  if (sentTo) {
    return (
      <>
        <AuthHeading
          ref={heading}
          title={t('forgot.sentTitle')}
          lead={t('forgot.sentBody', { email: sentTo, minutes: LIMITS.passwordResetMinutes })}
        />
        <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
          <Button onClick={() => setSentTo(null)}>{t('forgot.again')}</Button>
          <TextLink href="/login">{t('forgot.back')}</TextLink>
        </div>
      </>
    );
  }

  return (
    <>
      <AuthHeading title={t('forgot.title')} lead={t('forgot.lead')} />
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
        <Button type="submit" variant="primary" size="lg" block loading={busy} disabled={!hydrated}>
          {t('forgot.submit')}
        </Button>
      </form>
      <p className="mt-6 text-center">
        <TextLink href="/login">{t('forgot.back')}</TextLink>
      </p>
    </>
  );
}
