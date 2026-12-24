'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { LIMITS } from '@wp/config/limits';
import type { ChangePasswordInput } from '@wp/core/contracts/auth';
import { useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { InlineError } from '@/components/ui/inline-error';
import { PasswordInput } from '@/components/ui/input';
import { useToast } from '@/components/ui/toast';
import { api } from '@/lib/api/client';
import { ApiError } from '@/lib/api/error';
import { useErrorText } from '@/lib/query/use-error-text';
import { Block } from './block';
import { SESSIONS_KEY } from './sessions-block';

const wrongPassword = (error: unknown) =>
  error instanceof ApiError &&
  (error.details as { message?: string }[] | undefined)?.[0]?.message === 'wrong_password';

export function PasswordBlock({ email }: { email: string }) {
  const t = useTranslations('settings.account');
  const errorText = useErrorText();
  const toast = useToast();
  const client = useQueryClient();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [tried, setTried] = useState(false);
  const short = next.length < LIMITS.passwordMinLength;

  const change = useMutation({
    meta: { silent: true },
    mutationFn: (body: ChangePasswordInput) => api('/auth/password', { method: 'POST', body }),
    onSuccess: () => {
      setCurrent('');
      setNext('');
      setTried(false);
      toast({ message: t('passwordChanged') });
      // The other sessions have just ended.
      void client.invalidateQueries({ queryKey: SESSIONS_KEY });
    },
  });
  const reset = useMutation({
    mutationFn: () => api('/auth/forgot', { method: 'POST', body: { email } }),
    onSuccess: () => toast({ message: t('passwordSent') }),
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    setTried(true);
    if (current && !short && !change.isPending) {
      change.mutate({ currentPassword: current, newPassword: next });
    }
  };
  const wrong = wrongPassword(change.error);

  return (
    <Block title={t('password')}>
      <form onSubmit={submit} method="post" noValidate className="grid w-full gap-3">
        {change.error && !wrong ? <InlineError>{errorText(change.error)}</InlineError> : null}
        <Field
          label={t('currentPassword')}
          error={
            wrong ? t('wrongPassword') : tried && !current ? t('currentPasswordMissing') : null
          }
        >
          <PasswordInput
            value={current}
            onChange={(event) => {
              setCurrent(event.target.value);
              if (wrong) change.reset();
            }}
            autoComplete="current-password"
            maxLength={LIMITS.passwordMaxLength}
          />
        </Field>
        <Field
          label={t('newPassword')}
          hint={t('newPasswordHint', { min: LIMITS.passwordMinLength })}
          error={tried && short ? t('newPasswordShort', { min: LIMITS.passwordMinLength }) : null}
        >
          <PasswordInput
            value={next}
            onChange={(event) => setNext(event.target.value)}
            autoComplete="new-password"
            maxLength={LIMITS.passwordMaxLength}
          />
        </Field>
        <p className="text-caption text-text-muted">{t('passwordEndsSessions')}</p>
        <Button type="submit" className="justify-self-start" loading={change.isPending}>
          {t('changePassword')}
        </Button>
      </form>
      <Button
        variant="quiet"
        size="sm"
        className="-ml-3 h-auto! min-h-8 py-1.5 text-left whitespace-normal! max-md:min-h-11"
        loading={reset.isPending}
        onClick={() => reset.mutate()}
      >
        {t('sendPasswordLink')}
      </Button>
    </Block>
  );
}
