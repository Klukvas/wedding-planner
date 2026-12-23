'use client';

import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/dialog';
import { useToast } from '@/components/ui/toast';
import { api } from '@/lib/api/client';
import { useProblemText } from './problem-text';

export function LeaveButton({ weddingId }: { weddingId: string }) {
  const t = useTranslations('access.leave');
  const toast = useToast();
  const problem = useProblemText();
  const leave = async () => {
    try {
      await api(`/weddings/${weddingId}/team/me`, { method: 'DELETE' });
    } catch (error) {
      toast({ tone: 'error', message: problem(error) });
      throw error;
    }
    // A full load drops everything this person may no longer see.
    // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- a full load drops cached wedding data
    window.location.assign('/app');
  };
  return (
    <div>
      <ConfirmDialog
        trigger={<Button variant="destructive">{t('button')}</Button>}
        title={t('title')}
        description={t('body')}
        confirmLabel={t('confirm')}
        onConfirm={leave}
      />
    </div>
  );
}
