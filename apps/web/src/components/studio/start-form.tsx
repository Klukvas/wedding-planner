'use client';

import { useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';
import { useProblemText } from '@/components/access/problem-text';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Field } from '@/components/ui/field';
import { InlineError } from '@/components/ui/inline-error';
import { Input } from '@/components/ui/input';
import { useHydrated } from '@/components/ui/use-media-query';
import { api } from '@/lib/api/client';

export function StartForm() {
  const t = useTranslations('studio.start');
  const problem = useProblemText();
  const hydrated = useHydrated();
  const [name, setName] = useState('');
  const [venue, setVenue] = useState(false);
  const [missing, setMissing] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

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
      setFailure(problem(error));
      setBusy(false);
    }
  };

  return (
    <form onSubmit={(event) => void submit(event)} method="post" noValidate className="grid gap-4">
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
