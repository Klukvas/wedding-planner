'use client';

import { useTranslations } from 'next-intl';
import { useState, type FormEvent, type Ref } from 'react';
import { useProblemText } from '@/components/access/problem-text';
import { salesDisabled } from '@/components/billing/checkout';
import { useSalesNoticeFocus } from '@/components/billing/sales-notice';
import { Button, ButtonLink } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Field } from '@/components/ui/field';
import { InlineError } from '@/components/ui/inline-error';
import { Input } from '@/components/ui/input';
import { useHydrated } from '@/components/ui/use-media-query';
import { api } from '@/lib/api/client';

/** The reader is signed in already, so the way on is the account they have. */
export function StartClosed({
  message,
  onward,
  ref,
}: {
  message: string;
  onward: string;
  ref?: Ref<HTMLParagraphElement>;
}) {
  return (
    <>
      <p
        ref={ref}
        role={ref ? 'status' : undefined}
        tabIndex={ref ? -1 : undefined}
        className="mt-2 mb-6 text-body-touch text-text-secondary"
      >
        {message}
      </p>
      <ButtonLink href="/app">{onward}</ButtonLink>
    </>
  );
}

/** `onward` comes from the server: the account messages are not sent to this page. */
export function StartForm({ onward }: { onward: string }) {
  const t = useTranslations('studio.start');
  const problem = useProblemText();
  const hydrated = useHydrated();
  const [name, setName] = useState('');
  const [venue, setVenue] = useState(false);
  const [missing, setMissing] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [closed, setClosed] = useState(false);
  const notice = useSalesNoticeFocus<HTMLParagraphElement>(closed);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    setFailure(null);
    if (!name.trim()) {
      setMissing(true);
      event.currentTarget.querySelector('input')?.focus();
      return;
    }
    setBusy(true);
    try {
      await api('/studios', { method: 'POST', body: { name: name.trim(), isVenue: venue } });
      // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- the account now has a studio
      window.location.assign('/studio/weddings');
    } catch (error) {
      if (salesDisabled(error)) setClosed(true);
      else setFailure(problem(error));
      setBusy(false);
    }
  };

  if (closed) return <StartClosed ref={notice} message={t('closed')} onward={onward} />;

  return (
    <form onSubmit={(event) => void submit(event)} method="post" noValidate className="grid gap-4">
      <p className="my-2 text-body-touch text-text-secondary">{t('lead')}</p>
      {failure ? <InlineError>{failure}</InlineError> : null}
      <Field label={t('name')} hint={t('nameHint')} error={missing ? t('nameMissing') : null}>
        <Input
          value={name}
          maxLength={80}
          autoComplete="organization"
          onChange={(event) => {
            setName(event.target.value);
            setMissing(false);
          }}
        />
      </Field>
      <Checkbox
        label={t('venue')}
        hint={t('venueHint')}
        checked={venue}
        onChange={(event) => setVenue(event.target.checked)}
      />
      <Button type="submit" variant="primary" size="lg" block loading={busy} disabled={!hydrated}>
        {t('submit')}
      </Button>
    </form>
  );
}
