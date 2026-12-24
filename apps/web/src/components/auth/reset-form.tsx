'use client';

import { LIMITS } from '@wp/config/limits';
import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';
import { Button, ButtonLink, TextLink } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { InlineError } from '@/components/ui/inline-error';
import { PasswordInput } from '@/components/ui/input';
import { useHydrated } from '@/components/ui/use-media-query';
import { api } from '@/lib/api/client';
import { checkNewPassword } from '@/lib/validation';
import { AuthHeading } from './auth-heading';
import { text, useAuthForm } from './use-auth-form';

export function ResetForm({ token }: { token: string | null }) {
  const t = useTranslations('auth');
  const hydrated = useHydrated();
  const [done, setDone] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const { formProps, field, failure, busy } = useAuthForm({
    check: (data) => ({ password: checkNewPassword(text(data, 'password')) }),
    send: async (data) => {
      await api('/auth/reset', {
        method: 'POST',
        body: { token, password: text(data, 'password') },
      });
      setDone(true);
    },
    focusOnFailure: 'password',
  });
  useEffect(() => {
    if (done) heading.current?.focus();
  }, [done]);

  if (!token || done) {
    return (
      <>
        <AuthHeading
          ref={heading}
          title={t(done ? 'reset.doneTitle' : 'reset.missingTitle')}
          lead={t(done ? 'reset.doneBody' : 'reset.missingBody')}
        />
        <ButtonLink href={done ? '/login' : '/forgot'} variant="primary" size="lg" block>
          {t(done ? 'reset.login' : 'reset.request')}
        </ButtonLink>
      </>
    );
  }

  return (
    <>
      <AuthHeading title={t('reset.title')} lead={t('reset.lead')} />
      <form {...formProps}>
        {failure ? (
          <InlineError
            action={
              failure.code === 'token_invalid' ? (
                <TextLink href="/forgot">{t('reset.request')}</TextLink>
              ) : null
            }
          >
            {failure.text}
          </InlineError>
        ) : null}
        <Field
          label={t('newPassword')}
          hint={t('passwordHint', { min: LIMITS.passwordMinLength })}
          {...field('password')}
        >
          <PasswordInput
            name="password"
            autoComplete="new-password"
            maxLength={LIMITS.passwordMaxLength}
          />
        </Field>
        <Button type="submit" variant="primary" size="lg" block loading={busy} disabled={!hydrated}>
          {t('reset.submit')}
        </Button>
      </form>
    </>
  );
}
