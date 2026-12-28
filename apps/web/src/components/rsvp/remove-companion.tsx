'use client';

import { X } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { Button } from '../ui/button';

/** Taking back a companion who was already sent; asked twice, because the seat goes with them. */
export function RemoveCompanion({
  name,
  busy,
  onRemove,
}: {
  name: string;
  busy: boolean;
  onRemove: () => void;
}) {
  const t = useTranslations('rsvp.companion');
  const [asking, setAsking] = useState(false);
  if (!asking) {
    return (
      <button
        type="button"
        onClick={() => setAsking(true)}
        className="inline-flex min-h-11 items-center gap-2 justify-self-start rounded-m text-body text-text-secondary"
      >
        <X size={16} aria-hidden="true" />
        {t('remove')}
      </button>
    );
  }
  return (
    <div role="group" aria-label={t('question', { name })} className="grid gap-2">
      <p className="text-small text-text-secondary">{t('question', { name })}</p>
      <p className="text-small text-text-secondary">{t('linked')}</p>
      <div className="flex flex-wrap gap-2">
        <Button variant="destructive" loading={busy} onClick={onRemove}>
          {t('confirm')}
        </Button>
        <Button variant="quiet" onClick={() => setAsking(false)}>
          {t('keep')}
        </Button>
      </div>
    </div>
  );
}
