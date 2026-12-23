'use client';

import type { UnsubscribeDto } from '@wp/core/contracts/notifications';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { StatusPage } from '@/components/status/status-page';
import { Button } from '@/components/ui/button';
import { api } from '@/lib/api/client';
import { ApiError } from '@/lib/api/error';

/** Opening the page changes nothing: mail scanners follow links. The buttons do. */
export function UnsubscribeCard({
  token,
  initial,
  brandName,
}: {
  token: string;
  initial: UnsubscribeDto;
  brandName: string;
}) {
  const t = useTranslations('send.unsubscribe');
  const errors = useTranslations('errors');
  const [state, setState] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const what = state.kind === 'household' ? 'household' : (state.category ?? 'all');

  const set = async (off: boolean) => {
    setBusy(true);
    setProblem(null);
    const path = `/public/unsubscribe/${encodeURIComponent(token)}`;
    try {
      setState(await api<UnsubscribeDto>(off ? path : `${path}/resubscribe`, { method: 'POST' }));
    } catch (error) {
      setProblem(errors(error instanceof ApiError ? error.code : 'network'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <StatusPage
      title={t(state.unsubscribed ? 'done.title' : 'ask.title')}
      body={t(state.unsubscribed ? `done.${what}` : `ask.${what}`)}
      note={brandName}
    >
      <div className="grid justify-items-center gap-3">
        <Button
          variant={state.unsubscribed ? 'secondary' : 'primary'}
          size="guest"
          loading={busy}
          onClick={() => void set(!state.unsubscribed)}
        >
          {t(state.unsubscribed ? 'resubscribe' : 'confirm')}
        </Button>
        <p role="status" className="text-small text-danger empty:hidden">
          {problem}
        </p>
      </div>
    </StatusPage>
  );
}
