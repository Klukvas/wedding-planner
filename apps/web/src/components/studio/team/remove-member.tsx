'use client';

import { useQuery } from '@tanstack/react-query';
import type { InvitedHelperDto, StudioTeamDto } from '@wp/core/contracts/team';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { useProblemText } from '@/components/access/problem-text';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog } from '@/components/ui/dialog';
import { InlineError } from '@/components/ui/inline-error';
import { Skeleton } from '@/components/ui/skeleton';
import { api } from '@/lib/api/client';

type Member = StudioTeamDto['members'][number];

/**
 * Removing a member leaves the helpers they invited in place, so the owner is shown who they
 * are and decides before anything happens.
 */
export function RemoveMember({
  studioId,
  member,
  onRemoved,
}: {
  studioId: string;
  member: Member;
  onRemoved: (revokedHelpers: number) => void;
}) {
  const t = useTranslations('studio.team');
  const common = useTranslations('common');
  const problem = useProblemText();
  const [open, setOpen] = useState(false);
  const [revoke, setRevoke] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const path = `/studios/${studioId}/team/members/${member.id}`;

  const invited = useQuery({
    // Outside the team's key, so that refreshing the team does not ask about a removed member.
    queryKey: ['studio', studioId, 'member-helpers', member.id],
    queryFn: ({ signal }) => api<{ helpers: InvitedHelperDto[] }>(`${path}/helpers`, { signal }),
    enabled: open,
    staleTime: 0,
    meta: { silent: true },
  });
  const helpers = invited.data?.helpers ?? [];

  const remove = async () => {
    setBusy(true);
    setFailure(null);
    const revoking = revoke && helpers.length > 0;
    try {
      await api(revoking ? `${path}?revokeHelpers=true` : path, { method: 'DELETE' });
      setOpen(false);
      onRemoved(revoking ? helpers.length : 0);
    } catch (error) {
      setFailure(problem(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (busy) return;
        setOpen(next);
        setRevoke(false);
        setFailure(null);
      }}
      trigger={
        <Button size="sm" variant="quiet" aria-label={t('removeFor', { name: member.name })}>
          {t('remove')}
        </Button>
      }
      title={t('removeTitle', { name: member.name })}
      description={t('removeBody')}
      footer={
        <>
          <Button disabled={busy} onClick={() => setOpen(false)}>
            {common('cancel')}
          </Button>
          <Button
            variant="danger"
            loading={busy}
            disabled={invited.isPending}
            onClick={() => void remove()}
          >
            {t('remove')}
          </Button>
        </>
      }
    >
      {failure ? <InlineError className="mb-3">{failure}</InlineError> : null}
      {invited.isPending ? (
        <div role="status" aria-label={common('loading')}>
          <Skeleton className="h-5 w-full" />
        </div>
      ) : invited.isError ? (
        <InlineError>
          {problem(invited.error)}{' '}
          <Button size="xs" onClick={() => void invited.refetch()}>
            {t('retry')}
          </Button>
        </InlineError>
      ) : helpers.length > 0 ? (
        <div className="grid gap-3">
          <p className="text-text-secondary">{t('invitedHelpers', { name: member.name })}</p>
          <ul className="max-h-48 overflow-y-auto border-y border-line">
            {helpers.map((helper) => (
              <li key={helper.memberId} className="border-b border-line py-2 last:border-b-0">
                <span className="block font-medium wrap-anywhere">{helper.name}</span>
                <span className="block text-caption wrap-anywhere text-text-muted">
                  {helper.couple} · {helper.email}
                </span>
              </li>
            ))}
          </ul>
          <Checkbox
            label={t('revokeHelpers')}
            checked={revoke}
            disabled={busy}
            onChange={(event) => setRevoke(event.target.checked)}
          />
        </div>
      ) : null}
    </Dialog>
  );
}
