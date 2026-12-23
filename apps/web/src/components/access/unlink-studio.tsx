'use client';

import type { UnlinkConsequencesDto } from '@wp/core/contracts/team';
import type { Locale } from '@wp/config/locales';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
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
  /** Told how many households got a new guest link. */
  onUnlinked: (reissued: number) => void;
}) {
  const t = useTranslations('access.unlink');
  const locale = useLocale() as Locale;
  const problem = useProblemText();
  const [consequences, setConsequences] = useState<UnlinkConsequencesDto | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [reissue, setReissue] = useState(false);
  const path = `/weddings/${weddingId}/studio`;

  const ask = async () => {
    setBusy(true);
    setFailure(null);
    setReissue(false);
    try {
      await api(path, { method: 'DELETE' });
      onUnlinked(0);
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
      const done = await api<UnlinkConsequencesDto>(
        `${path}?confirm=true${reissue ? '&reissueLinks=true' : ''}`,
        { method: 'DELETE' },
      );
      setConsequences(null);
      onUnlinked(done.guestLinks.reissued);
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
        consequences.guestLinks.active > 0
          ? t('links', { count: consequences.guestLinks.active })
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
        {consequences?.guestLinks.canReissue && consequences.guestLinks.active > 0 ? (
          <div className="mt-4 border-t border-line pt-3">
            <Checkbox
              label={t('reissue')}
              hint={t('reissueHint')}
              checked={reissue}
              disabled={busy}
              onChange={(event) => setReissue(event.target.checked)}
            />
          </div>
        ) : null}
      </Dialog>
    </div>
  );
}
