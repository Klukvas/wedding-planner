'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { SessionDto } from '@wp/core/contracts/auth';
import { LogOut } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useRef, useState } from 'react';
import { focusWhenClear } from '@/components/guests/focus';
import { useSignOut } from '@/components/shell/use-sign-out';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/dialog';
import { InlineError } from '@/components/ui/inline-error';
import { Skeleton } from '@/components/ui/skeleton';
import { useToast } from '@/components/ui/toast';
import { api } from '@/lib/api/client';
import { useErrorText } from '@/lib/query/use-error-text';
import { Block } from './block';

export const SESSIONS_KEY = ['auth', 'sessions'] as const;

export function SessionsBlock() {
  const t = useTranslations('settings.account');
  const locale = useLocale();
  const errorText = useErrorText();
  const toast = useToast();
  const signOut = useSignOut();
  const client = useQueryClient();
  const [asking, setAsking] = useState(false);
  const sessions = useQuery({
    queryKey: SESSIONS_KEY,
    queryFn: ({ signal }) => api<{ sessions: SessionDto[] }>('/auth/sessions', { signal }),
  });
  const rows = useRef<HTMLUListElement>(null);
  const signOutButton = useRef<HTMLButtonElement>(null);
  // The row of an ended session goes, and its button with it: the next one takes the focus.
  const leaveRow = (id: string) => {
    const buttons = [...(rows.current?.querySelectorAll<HTMLElement>('[data-end]') ?? [])];
    const at = buttons.findIndex((button) => button.dataset.end === id);
    (buttons[at + 1] ?? buttons[at - 1] ?? signOutButton.current)?.focus();
  };
  const refresh = () => client.invalidateQueries({ queryKey: SESSIONS_KEY });
  const end = useMutation({
    mutationFn: (id: string) => api(`/auth/sessions/${id}`, { method: 'DELETE' }),
    onSuccess: (_result, id) => {
      leaveRow(id);
      toast({ message: t('sessionEnded') });
    },
    onSettled: refresh,
  });
  const endOthers = useMutation({
    meta: { silent: true },
    mutationFn: () => api('/auth/sessions', { method: 'DELETE' }),
    onSuccess: () => toast({ message: t('othersEnded') }),
    onSettled: refresh,
  });

  const date = new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'long' });
  const list = sessions.data?.sessions;
  const others = list?.filter((s) => !s.current) ?? [];

  return (
    <Block title={t('session')}>
      {sessions.isPending ? <Skeleton className="h-16 w-full" /> : null}
      {sessions.error && !list ? <InlineError>{errorText(sessions.error)}</InlineError> : null}
      {list ? (
        <ul ref={rows} className="w-full border-t border-line">
          {list.map((session) => (
            <li
              key={session.id}
              className="flex min-h-14 flex-wrap items-center justify-between gap-x-3 border-b border-line py-2"
            >
              <span className="min-w-0">
                <span className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">{session.device ?? t('unknownDevice')}</span>
                  {session.current ? <Badge tone="ok">{t('thisDevice')}</Badge> : null}
                </span>
                <span className="block text-caption text-text-muted">
                  {t('lastSeen', { date: date.format(new Date(session.lastSeenAt)) })}
                </span>
              </span>
              {session.current ? null : (
                <Button
                  data-end={session.id}
                  variant="quiet"
                  size="sm"
                  className="-mr-3"
                  aria-label={t('endSession', { device: session.device ?? t('unknownDevice') })}
                  loading={end.isPending && end.variables === session.id}
                  onClick={() => end.mutate(session.id)}
                >
                  {t('end')}
                </Button>
              )}
            </li>
          ))}
        </ul>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button ref={signOutButton} icon={LogOut} onClick={() => void signOut()}>
          {t('signOut')}
        </Button>
        {others.length > 0 ? (
          <Button variant="quiet" onClick={() => setAsking(true)}>
            {t('endOthers')}
          </Button>
        ) : null}
      </div>
      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        title={t('endOthersTitle')}
        description={t('endOthersBody')}
        confirmLabel={t('endOthers')}
        onConfirm={async () => {
          await endOthers.mutateAsync();
          // "End others" is gone with them.
          focusWhenClear(() => signOutButton.current);
        }}
      />
    </Block>
  );
}
