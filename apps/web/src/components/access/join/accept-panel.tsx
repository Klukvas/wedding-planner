'use client';

import type { AcceptInviteDto, InvitePreviewDto } from '@wp/core/contracts/team';
import { useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Field } from '@/components/ui/field';
import { InlineError, Notice } from '@/components/ui/inline-error';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { api } from '@/lib/api/client';
import { ApiError } from '@/lib/api/error';
import { useProblemText } from '../problem-text';

/** Where an accepted invitation leads. */
function destination({ kind, weddingId }: AcceptInviteDto): string {
  if (kind === 'couple' || kind === 'helper') return `/app/w/${weddingId}/overview`;
  return '/studio/weddings';
}

export function AcceptPanel({
  token,
  preview,
  studios,
  onMismatch,
}: {
  token: string;
  preview: InvitePreviewDto;
  studios: readonly { id: string; name: string }[];
  onMismatch: () => void;
}) {
  const t = useTranslations('access.join');
  const problem = useProblemText();
  const linking = preview.kind === 'studio_link';
  const [own, setOwn] = useState(studios);
  const [studioId, setStudioId] = useState(studios[0]?.id ?? '');
  const [name, setName] = useState('');
  const [venue, setVenue] = useState(false);
  const [missing, setMissing] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const creating = linking && own.length === 0;

  const accept = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    setFailure(null);
    if (creating && !name.trim()) {
      setMissing(true);
      event.currentTarget.querySelector('input')?.focus();
      return;
    }
    setBusy(true);
    try {
      let chosen = studioId;
      if (creating) {
        const created = await api<{ id: string }>('/studios', {
          method: 'POST',
          body: { name: name.trim(), isVenue: venue },
        });
        chosen = created.id;
        // A refused acceptance must not create the studio a second time.
        setOwn([{ id: created.id, name: name.trim() }]);
        setStudioId(created.id);
      }
      const accepted = await api<AcceptInviteDto>('/team-invites/accept', {
        method: 'POST',
        body: { token, studioId: linking ? chosen : undefined },
      });
      window.location.assign(destination(accepted));
    } catch (error) {
      if (error instanceof ApiError && error.code === 'invite_email_mismatch') onMismatch();
      else if (linking && error instanceof ApiError && error.code === 'read_only') {
        setFailure(t('studioInactive'));
      } else setFailure(problem(error));
      setBusy(false);
    }
  };

  return (
    <form onSubmit={(event) => void accept(event)} method="post" noValidate className="grid gap-4">
      {failure ? <InlineError>{failure}</InlineError> : null}
      {creating ? (
        <>
          <Notice>{t('createStudio')}</Notice>
          <div className="grid gap-1">
            <Field label={t('studioName')} error={missing ? t('studioMissing') : null}>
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
              checked={venue}
              onChange={(event) => setVenue(event.target.checked)}
            />
          </div>
        </>
      ) : linking && own.length > 1 ? (
        <Field label={t('whichStudio')}>
          <Select
            value={studioId}
            onValueChange={setStudioId}
            options={own.map((studio) => ({ value: studio.id, label: studio.name }))}
          />
        </Field>
      ) : null}
      <Button type="submit" variant="primary" size="lg" block loading={busy}>
        {t(linking ? 'acceptWedding' : 'accept')}
      </Button>
    </form>
  );
}
