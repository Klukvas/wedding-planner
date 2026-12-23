'use client';

import { useMutation } from '@tanstack/react-query';
import { LOCALES, type Locale } from '@wp/config/locales';
import type { UserDto } from '@wp/core/contracts/auth';
import { LogOut, Send } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useState, type FormEvent, type ReactNode } from 'react';
import { useSignOut } from '@/components/shell/use-sign-out';
import { useSwitchLocale } from '@/components/shell/use-switch-locale';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { useToast } from '@/components/ui/toast';
import { api } from '@/lib/api/client';
import { LOCALE_NAMES } from '@/lib/locales';
import { useUnsavedChanges } from '@/lib/unsaved';

/** A labelled band: what it is on the left, the controls on the right. */
function Block({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="grid grid-cols-1 gap-3 wrap-anywhere border-t border-line py-6 first:border-t-0 first:pt-0 md:grid-cols-[200px_minmax(0,420px)] md:gap-8">
      <h2 className="font-display text-display-s">{title}</h2>
      <div className="grid justify-items-start gap-3">{children}</div>
    </section>
  );
}

export function AccountSettings({ user }: { user: UserDto }) {
  const t = useTranslations('settings.account');
  const common = useTranslations('common');
  const locale = useLocale() as Locale;
  const router = useRouter();
  const toast = useToast();
  const signOut = useSignOut();
  const { change } = useSwitchLocale(true);
  const [name, setName] = useState(user.name);
  const [savedName, setSavedName] = useState(user.name);
  const dirty = name.trim() !== savedName;
  useUnsavedChanges(dirty);

  const rename = useMutation({
    mutationFn: (value: string) => api('/auth/me', { method: 'PATCH', body: { name: value } }),
    onSuccess: (_data, value) => {
      setSavedName(value);
      setName(value);
      toast({ message: common('saved') });
      router.refresh();
    },
  });
  const resend = useMutation({
    mutationFn: () => api('/auth/resend-verification', { method: 'POST' }),
    onSuccess: () => toast({ message: common('verifySent') }),
  });
  const password = useMutation({
    mutationFn: () => api('/auth/forgot', { method: 'POST', body: { email: user.email } }),
    onSuccess: () => toast({ message: t('passwordSent') }),
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (dirty && name.trim()) rename.mutate(name.trim());
  };

  return (
    <div>
      <Block title={t('profile')}>
        <form onSubmit={submit} method="post" className="grid w-full justify-items-start gap-3">
          <Field label={t('name')} hint={t('nameHint')} className="w-full">
            <Input
              value={name}
              onChange={(event) => setName(event.target.value)}
              autoComplete="name"
              maxLength={80}
              required
            />
          </Field>
          <div className="flex items-center gap-3">
            <Button type="submit" loading={rename.isPending} disabled={!dirty || !name.trim()}>
              {t('save')}
            </Button>
            <span role="status" className="text-caption text-text-muted">
              {dirty ? common('unsaved') : null}
            </span>
          </div>
        </form>
      </Block>

      <Block title={t('email')}>
        <p className="flex flex-wrap items-center gap-2">
          <span className="break-all">{user.email}</span>
          <Badge tone={user.emailVerified ? 'ok' : 'warn'}>
            {t(user.emailVerified ? 'verified' : 'unverified')}
          </Badge>
        </p>
        {user.emailVerified ? null : (
          <Button loading={resend.isPending} onClick={() => resend.mutate()}>
            {t('resend')}
          </Button>
        )}
      </Block>

      <Block title={common('language')}>
        <Field label={t('language')} hint={t('languageHint')} className="w-full">
          <Select
            value={locale}
            onValueChange={(value) => change(value as Locale)}
            options={LOCALES.map((value) => ({ value, label: LOCALE_NAMES[value].name }))}
          />
        </Field>
      </Block>

      <Block title={t('password')}>
        <p className="text-text-secondary">{t('passwordHint', { email: user.email })}</p>
        <Button icon={Send} loading={password.isPending} onClick={() => password.mutate()}>
          {t('sendPasswordLink')}
        </Button>
      </Block>

      <Block title={t('session')}>
        <p className="text-text-secondary">{t('sessionHint')}</p>
        <Button icon={LogOut} onClick={() => void signOut()}>
          {t('signOut')}
        </Button>
      </Block>
    </div>
  );
}
