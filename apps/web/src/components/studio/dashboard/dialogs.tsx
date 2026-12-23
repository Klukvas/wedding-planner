'use client';

import type { StudioWeddingRow } from '@wp/core/contracts/studio';
import type { WeddingSummaryDto } from '@wp/core/contracts/wedding';
import { isArchived, isLocalDate } from '@wp/core/time';
import { useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';
import { EmailForm } from '@/components/access/email-form';
import { useProblemText } from '@/components/access/problem-text';
import { Button } from '@/components/ui/button';
import { DateField } from '@/components/ui/date-time';
import { Dialog } from '@/components/ui/dialog';
import { Field } from '@/components/ui/field';
import { InlineError } from '@/components/ui/inline-error';
import { Input } from '@/components/ui/input';
import { useToast } from '@/components/ui/toast';
import { api } from '@/lib/api/client';
import { coupleLabel } from './cells';

export function InviteCoupleDialog({
  wedding,
  onClose,
  onDone,
}: {
  wedding: StudioWeddingRow | null;
  onClose: () => void;
  onDone: () => void;
}) {
  const t = useTranslations('studio.invite');
  const invites = useTranslations('access.invites');
  const partners = useTranslations('access.partners');
  const common = useTranslations('common');
  const toast = useToast();
  return (
    <Dialog
      open={wedding !== null}
      onOpenChange={(open) => !open && onClose()}
      title={t('title')}
      description={wedding ? t('body', { couple: coupleLabel(wedding, common('and')) }) : ''}
    >
      {wedding ? (
        <EmailForm
          autoFocus
          label={partners('coupleEmail')}
          hint={invites('hint')}
          submitLabel={partners('inviteCouple')}
          onSubmit={async (email) => {
            await api(`/weddings/${wedding.id}/team/invites`, {
              method: 'POST',
              body: { kind: 'couple', email },
            });
            toast({ message: invites('sent', { email }) });
            onDone();
            onClose();
          }}
        />
      ) : null}
    </Dialog>
  );
}

function DuplicateForm({
  studioId,
  wedding,
  onDone,
}: {
  studioId: string;
  wedding: StudioWeddingRow;
  onDone: (created: WeddingSummaryDto) => void;
}) {
  const t = useTranslations('studio.duplicate');
  const form = useTranslations('studio.newWedding');
  const problem = useProblemText();
  const [first, setFirst] = useState('');
  const [second, setSecond] = useState('');
  const [date, setDate] = useState('');
  const [tried, setTried] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // The server decides in the wedding's own zone; this is for the obvious wrong year.
  const past = isLocalDate(date) && isArchived(date, 'UTC', new Date());

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    setTried(true);
    setFailure(null);
    if (!first.trim() || !second.trim() || !date || past) {
      requestAnimationFrame(() =>
        document.querySelector<HTMLElement>('[role="dialog"] [aria-invalid]')?.focus(),
      );
      return;
    }
    setBusy(true);
    try {
      onDone(
        await api<WeddingSummaryDto>(`/studios/${studioId}/weddings/${wedding.id}/duplicate`, {
          method: 'POST',
          body: { partner1Name: first.trim(), partner2Name: second.trim(), date },
        }),
      );
    } catch (error) {
      setFailure(problem(error));
      setBusy(false);
    }
  };
  const missing = (value: string, message: string) => (tried && !value.trim() ? message : null);

  return (
    <form onSubmit={(event) => void submit(event)} method="post" noValidate className="grid gap-3">
      {failure ? <InlineError>{failure}</InlineError> : null}
      <Field label={form('first')} error={missing(first, form('nameMissing'))}>
        <Input autoFocus value={first} maxLength={80} onChange={(e) => setFirst(e.target.value)} />
      </Field>
      <Field label={form('second')} error={missing(second, form('nameMissing'))}>
        <Input value={second} maxLength={80} onChange={(e) => setSecond(e.target.value)} />
      </Field>
      <Field
        label={form('date')}
        error={missing(date, form('dateMissing')) ?? (past ? form('datePast') : null)}
      >
        <DateField value={date} onChange={(e) => setDate(e.target.value)} />
      </Field>
      <div className="flex justify-end">
        <Button type="submit" variant="primary" loading={busy}>
          {t('submit')}
        </Button>
      </div>
    </form>
  );
}

export function DuplicateDialog({
  studioId,
  wedding,
  onClose,
  onDone,
}: {
  studioId: string;
  wedding: StudioWeddingRow | null;
  onClose: () => void;
  onDone: (created: WeddingSummaryDto) => void;
}) {
  const t = useTranslations('studio.duplicate');
  const common = useTranslations('common');
  return (
    <Dialog
      open={wedding !== null}
      onOpenChange={(open) => !open && onClose()}
      title={t('title')}
      description={wedding ? t('body', { couple: coupleLabel(wedding, common('and')) }) : ''}
    >
      {wedding ? <DuplicateForm studioId={studioId} wedding={wedding} onDone={onDone} /> : null}
    </Dialog>
  );
}
