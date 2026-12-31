'use client';

import { LIMITS } from '@wp/config/limits';
import type { Locale } from '@wp/config/locales';
import type { LegalDocumentsDto } from '@wp/core/contracts/legal-documents';
import { useLocale, useTranslations } from 'next-intl';
import { useRef, useState } from 'react';
import { Button, ButtonLink, TextLink } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Field } from '@/components/ui/field';
import { InlineError, Notice } from '@/components/ui/inline-error';
import { Input, PasswordInput } from '@/components/ui/input';
import { RadioGroup } from '@/components/ui/radio-group';
import { UntilReady } from '@/components/ui/until-ready';
import { useHydrated } from '@/components/ui/use-media-query';
import { salesDisabled } from '@/components/billing/checkout';
import { useSalesNoticeFocus } from '@/components/billing/sales-notice';
import { api } from '@/lib/api/client';
import { setLocaleCookie } from '@/lib/locale-cookie';
import { checkEmail, checkNewPassword, checkRequired } from '@/lib/validation';
// Relative: the tests of this form load it without the app's path alias.
import { forgetStart, START_PATH } from '../../lib/start-wedding';
import { RegistrationDocuments, useRegistrationDocuments } from './registration-documents';
import { registrationOpen } from './registration-sales';
import { AuthHeading } from './auth-heading';
import { text, useAuthForm } from './use-auth-form';

type Role = 'couple' | 'organiser';

export function RegisterForm({
  initialRole,
  documents,
  availability,
  fresh = false,
}: {
  initialRole: Role;
  documents: LegalDocumentsDto | null;
  availability: 'open' | 'closed' | 'unknown';
  /** Came from the home page card: a couple goes on to the new wedding, already filled in. */
  fresh?: boolean;
}) {
  const t = useTranslations('auth');
  const locale = useLocale() as Locale;
  const hydrated = useHydrated();
  const legal = useRegistrationDocuments(documents, locale);
  const { submitRef } = legal;
  const [role, setRole] = useState<Role>(initialRole);
  // The account and the studio are two calls; a failed second one must not repeat the first.
  const registered = useRef(false);
  const [studioPending, setStudioPending] = useState(false);
  const organiser = role === 'organiser';
  const login = fresh ? `/login?next=${START_PATH}` : '/login';
  const [closed, setClosed] = useState<'before' | 'after' | null>(null);
  const heading = useSalesNoticeFocus<HTMLHeadingElement>(closed !== null);
  const studioNote =
    closed || availability === 'closed'
      ? t('register.closed')
      : availability === 'unknown'
        ? t('register.unknown')
        : null;

  const { formProps, field, failure, failureRef, busy, setBusy } = useAuthForm({
    revealInvalidField: Boolean(legal.shown) && !studioPending,
    check: (data) => ({
      name: checkRequired(text(data, 'name'), 'nameRequired'),
      ...(organiser
        ? { studio: checkRequired(text(data, 'studio'), 'studioRequired') }
        : undefined),
      email: checkEmail(text(data, 'email')),
      password: registered.current ? null : checkNewPassword(text(data, 'password')),
      terms: registered.current ? null : legal.check(data),
    }),
    send: async (data) => {
      if (organiser && !(await registrationOpen())) {
        setClosed(registered.current ? 'after' : 'before');
        setBusy(false);
        return;
      }
      if (!registered.current) {
        if (!(await legal.register(data))) return setBusy(false);
        registered.current = true;
        setLocaleCookie(locale);
      }
      if (organiser) {
        try {
          await api('/studios', {
            method: 'POST',
            body: { name: text(data, 'studio'), isVenue: data.get('venue') === 'on' },
          });
        } catch (error) {
          if (salesDisabled(error)) {
            setClosed('after');
            setBusy(false);
            return;
          }
          setStudioPending(true);
          throw error;
        }
      }
      // The card's names are for a couple's own wedding; a studio has no use for them.
      if (organiser) forgetStart();
      window.location.assign(organiser ? '/studio/weddings' : fresh ? START_PATH : '/app');
    },
  });

  if (studioNote && organiser) {
    // Under the "Studio registration" heading the full sentence would say it twice.
    const lead =
      closed === 'after'
        ? t('register.closedAfter')
        : closed || availability === 'closed'
          ? t('register.closedLead')
          : studioNote;
    return (
      <>
        <AuthHeading ref={heading} title={t('register.studioTitle')} lead={lead} />
        {closed === 'after' ? (
          <ButtonLink href="/app">{t('register.accountReady')}</ButtonLink>
        ) : (
          <ButtonLink href="/register?role=couple" variant="primary">
            {t('register.asCouple')}
          </ButtonLink>
        )}
      </>
    );
  }

  return (
    <>
      <AuthHeading title={t('register.title')} lead={t('register.lead')} />
      <form {...formProps}>
        {failure ? (
          <InlineError
            ref={legal.shown ? failureRef : undefined}
            action={
              failure.code === 'email_taken' ? (
                <TextLink href={login}>{t('register.login')}</TextLink>
              ) : null
            }
          >
            {studioPending ? `${failure.text} ${t('register.studioFailed')}` : failure.text}
          </InlineError>
        ) : null}
        {studioNote ? (
          <Notice>{studioNote}</Notice>
        ) : (
          <UntilReady>
            <RadioGroup
              legend={t('register.who')}
              appearance="cards"
              name="role"
              value={role}
              onValueChange={setRole}
              options={[
                {
                  value: 'couple',
                  label: t('register.couple'),
                  hint: t('register.coupleHint'),
                  disabled: busy,
                },
                {
                  value: 'organiser',
                  label: t('register.organiser'),
                  hint: t('register.organiserHint'),
                  disabled: busy,
                },
              ]}
            />
          </UntilReady>
        )}
        <Field label={t('register.name')} {...field('name')}>
          <Input name="name" autoComplete="name" maxLength={80} />
        </Field>
        {organiser ? (
          <div className="grid gap-1">
            <Field label={t('register.studioName')} {...field('studio')}>
              <Input name="studio" autoComplete="organization" maxLength={80} />
            </Field>
            <Checkbox name="venue" label={t('register.venue')} />
          </div>
        ) : null}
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
        {studioPending ? null : (
          <RegistrationDocuments state={legal} busy={busy} {...field('terms')} />
        )}
        <Button
          ref={submitRef}
          type="submit"
          variant="primary"
          size="lg"
          block
          loading={busy}
          disabled={!hydrated || (!studioPending && legal.blocked)}
        >
          {t('register.submit')}
        </Button>
      </form>
      <p className="mt-6 flex flex-wrap items-center justify-center gap-x-2 text-text-muted">
        {t('register.haveAccount')}
        <TextLink href={login}>{t('register.login')}</TextLink>
      </p>
    </>
  );
}
