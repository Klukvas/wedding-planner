'use client';

import type { UnlinkConsequencesDto } from '@wp/core/contracts/team';
import type { Locale } from '@wp/config/locales';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { InlineError } from '@/components/ui/inline-error';
import { api } from '@/lib/api/client';
import { ApiError } from '@/lib/api/error';
import { longDate } from '@/lib/format';
import { useProblemText } from './problem-text';

/**
 * The server describes what ending the organiser's part takes with it; nothing changes until
 * the person has read that and confirmed.
 */
export function UnlinkStudio({
  weddingId,
  byStudio,
  onUnlinked,
}: {
  weddingId: string;
  /** The studio itself gives the wedding up. */
  byStudio: boolean;
  onUnlinked: () => void;
}) {
  const t = useTranslations('access.unlink');
  const locale = useLocale() as Locale;
  const problem = useProblemText();
  const [consequences, setConsequences] = useState<UnlinkConsequencesDto | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const path = `/weddings/${weddingId}/studio`;

  const ask = async () => {
    setBusy(true);
    setFailure(null);
    try {
      await api(path, { method: 'DELETE' });
      onUnlinked();
    } catch (error) {
      if (error instanceof ApiError && error.code === 'confirmation_required') {
        setConsequences(error.details as UnlinkConsequencesDto);
      } else setFailure(problem(error));
    } finally {
      setBusy(false);
    }
  };
  const confirm = async () => {
    setBusy(true);
    setFailure(null);
    try {
      await api(`${path}?confirm=true`, { method: 'DELETE' });
      setConsequences(null);
      onUnlinked();
    } catch (error) {
      setFailure(problem(error));
    } finally {
      setBusy(false);
    }
  };

  const points = consequences
    ? [
        t(byStudio ? 'studioLosesAccess' : 'losesAccess', { studio: consequences.studio.name }),
        t(byStudio ? 'coupleKeepsData' : 'keepsData'),
        consequences.fullAccess.keeps === 'grace'
          ? t('fullUntil', { date: longDate(consequences.fullAccess.until!, locale) })
          : t(consequences.fullAccess.keeps === 'purchase' ? 'fullPaid' : 'fullNone'),
        consequences.brandRemoved ? t('brand') : null,
        consequences.removedHelpers.length > 0
          ? t('helpers', { names: consequences.removedHelpers.map((h) => h.name).join(', ') })
          : null,
        consequences.revokedInvites > 0
          ? t('invites', { count: consequences.revokedInvites })
          : null,
      ].filter(Boolean)
    : [];

  return (
    <div className="grid justify-items-start gap-2">
      {failure && !consequences ? <InlineError>{failure}</InlineError> : null}
      <Button variant="destructive" loading={busy && !consequences} onClick={() => void ask()}>
        {t(byStudio ? 'studioButton' : 'button')}
      </Button>
      <Dialog
        open={consequences !== null}
        onOpenChange={(open) => !open && !busy && setConsequences(null)}
        title={
          consequences
            ? t(byStudio ? 'studioTitle' : 'title', { studio: consequences.studio.name })
            : ''
        }
        footer={
          <>
            <Button disabled={busy} onClick={() => setConsequences(null)}>
              {t('keep')}
            </Button>
            <Button variant="danger" loading={busy} onClick={() => void confirm()}>
              {t(byStudio ? 'studioConfirm' : 'confirm')}
            </Button>
          </>
        }
      >
        {failure ? <InlineError className="mb-3">{failure}</InlineError> : null}
        <ul className="grid list-disc gap-2 pl-5 text-text-secondary marker:text-control">
          {points.map((point) => (
            <li key={point}>{point}</li>
          ))}
        </ul>
      </Dialog>
    </div>
  );
}
