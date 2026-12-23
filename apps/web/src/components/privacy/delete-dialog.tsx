'use client';

import { useMutation } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useState, type FormEvent, type ReactNode } from 'react';
import { useProblemText } from '@/components/access/problem-text';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field } from '@/components/ui/field';
import { InlineError } from '@/components/ui/inline-error';
import { PasswordInput } from '@/components/ui/input';
import { api } from '@/lib/api/client';
import { ApiError } from '@/lib/api/error';

const wrongPassword = (error: unknown) =>
  error instanceof ApiError &&
  Array.isArray(error.details) &&
  (error.details as { message?: string }[]).some((d) => d.message === 'wrong_password');

/** A deletion is named on its button and asks for the password: an open session is not enough. */
export function DeleteDialog({
  path,
  trigger,
  title,
  description,
  confirmLabel,
  onDone,
  onRefused,
}: {
  path: string;
  trigger: string;
  title: string;
  description: ReactNode;
  confirmLabel: string;
  onDone: () => void;
  /** Something else stands in the way; the page knows how to say what. */
  onRefused?: () => void;
}) {
  const t = useTranslations('privacy.password');
  const common = useTranslations('common');
  const problem = useProblemText();
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState('');
  const [missing, setMissing] = useState(false);
  const request = useMutation({
    meta: { silent: true },
    mutationFn: (value: string) => api(path, { method: 'POST', body: { password: value } }),
    onSuccess: () => {
      close(false);
      onDone();
    },
    onError: (error) => {
      if (error instanceof ApiError && error.code === 'conflict') onRefused?.();
    },
  });
  function close(next: boolean) {
    setOpen(next);
    if (next) return;
    setPassword('');
    setMissing(false);
    request.reset();
  }
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (request.isPending) return;
    if (!password) return setMissing(true);
    request.mutate(password);
  };
  const wrong = wrongPassword(request.error);
  return (
    <>
      <Button variant="destructive" onClick={() => close(true)}>
        {trigger}
      </Button>
      <Dialog open={open} onOpenChange={close} title={title} description={description}>
        <form onSubmit={submit} method="post" noValidate className="grid gap-4">
          <Field label={t('label')} error={missing ? t('missing') : wrong ? t('wrong') : undefined}>
            <PasswordInput
              value={password}
              autoComplete="current-password"
              onChange={(event) => {
                setPassword(event.target.value);
                setMissing(false);
                if (request.error) request.reset();
              }}
            />
          </Field>
          {request.error && !wrong ? <InlineError>{problem(request.error)}</InlineError> : null}
          <div className="flex flex-col-reverse gap-2 md:flex-row md:justify-end">
            <Button onClick={() => close(false)}>{common('cancel')}</Button>
            <Button type="submit" variant="danger" loading={request.isPending}>
              {confirmLabel}
            </Button>
          </div>
        </form>
      </Dialog>
    </>
  );
}
