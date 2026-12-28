'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { InviteDto, StudioTeamDto } from '@wp/core/contracts/team';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useSalesNotice } from '@/components/billing/sales-notice';
import { StudioPlanLink } from '@/components/billing/studio-plan-link';
import { EmailForm } from '@/components/access/email-form';
import { InviteList } from '@/components/access/invite-list';
import { useProblemText } from '@/components/access/problem-text';
import { Section } from '@/components/access/section';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/dialog';
import { Notice } from '@/components/ui/inline-error';
import { PageHeader } from '@/components/ui/page-header';
import { useToast } from '@/components/ui/toast';
import { api } from '@/lib/api/client';
import { RemoveMember } from './remove-member';

export function TeamScreen({
  studioId,
  initial,
  owner,
  writable,
  held,
}: {
  studioId: string;
  initial: StudioTeamDto;
  owner: boolean;
  writable: boolean;
  /** A payment waits to be checked: that, not a lapsed plan, is why nothing can be done. */
  held: boolean;
}) {
  const t = useTranslations('studio.team');
  const notice = useSalesNotice();
  const invites = useTranslations('access.invites');
  const router = useRouter();
  const client = useQueryClient();
  const toast = useToast();
  const problem = useProblemText();
  const queryKey = ['studio', studioId, 'team'];
  const base = `/studios/${studioId}/team`;
  const team = useQuery({
    queryKey,
    queryFn: ({ signal }) => api<StudioTeamDto>(base, { signal }),
    initialData: initial,
  }).data;
  const refresh = () => client.invalidateQueries({ queryKey });
  const report = (error: unknown) => toast({ tone: 'error', message: problem(error) });

  const act = async (path: string, init: { method: 'DELETE' | 'POST'; body?: unknown }) => {
    try {
      await api(path, init);
    } catch (error) {
      report(error);
      throw error;
    } finally {
      await refresh();
    }
  };
  const resend = useMutation({
    meta: { silent: true },
    mutationFn: (item: InviteDto) =>
      api<InviteDto>(`${base}/invites/${item.id}/resend`, { method: 'POST' }),
    onSuccess: (_reply, item) => toast({ message: invites('sent', { email: item.email }) }),
    onError: report,
    onSettled: refresh,
  });

  // Open invitations hold their places.
  const used = team.members.length + team.invites.filter((invite) => !invite.expired).length;
  const full = team.teamSize !== null && used >= team.teamSize;

  return (
    <>
      <PageHeader
        title={t('title')}
        description={
          team.teamSize === null ? t('description') : t('places', { used, limit: team.teamSize })
        }
      />

      {owner && team.members.some((member) => member.readOnly) ? (
        <Notice tone="warn" className="mb-6" action={<StudioPlanLink from="team" />}>
          {t('overSize')}
        </Notice>
      ) : null}

      <Section title={t('members')} description={t('membersHint')}>
        <ul className="border-t border-line">
          {team.members.map((member) => (
            <li
              key={member.id}
              className="flex flex-col gap-2 border-b border-line py-3 md:flex-row md:items-center md:gap-4"
            >
              <div className="min-w-0 flex-1">
                <p className="flex flex-wrap items-center gap-2">
                  <span className="font-medium wrap-anywhere">{member.name}</span>
                  <Badge tone={member.role === 'owner' ? 'ok' : 'neutral'}>{t(member.role)}</Badge>
                  {member.you ? <Badge>{t('you')}</Badge> : null}
                  {member.readOnly ? <Badge tone="warn">{t('viewOnly')}</Badge> : null}
                </p>
                <p className="text-caption wrap-anywhere text-text-muted">{member.email}</p>
              </div>
              {owner && !member.you ? (
                <div className="flex flex-wrap gap-2">
                  {writable ? (
                    <ConfirmDialog
                      trigger={
                        <Button size="sm" aria-label={t('transferTo', { name: member.name })}>
                          {t('transfer')}
                        </Button>
                      }
                      tone="primary"
                      title={t('transferTitle', { name: member.name })}
                      description={t('transferBody')}
                      confirmLabel={t('transferConfirm')}
                      onConfirm={async () => {
                        await act(`${base}/transfer`, {
                          method: 'POST',
                          body: { memberId: member.id },
                        });
                        // The role changes what every studio page offers.
                        window.location.reload();
                      }}
                    />
                  ) : null}
                  <RemoveMember
                    studioId={studioId}
                    member={member}
                    onRemoved={(revoked) => {
                      if (revoked > 0) toast({ message: t('helpersRevoked', { count: revoked }) });
                      void refresh();
                      router.refresh();
                    }}
                  />
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      </Section>

      {owner ? (
        <Section title={t('inviteTitle')} description={t('inviteHint')}>
          <InviteList
            invites={team.invites}
            busyId={resend.isPending ? resend.variables?.id : undefined}
            onResend={writable ? (item) => resend.mutate(item) : undefined}
            onRevoke={(item) => act(`${base}/invites/${item.id}`, { method: 'DELETE' })}
          />
          {!writable ? (
            <Notice action={held && notice ? null : <StudioPlanLink from="team" />}>
              {t(held ? 'inviteHeld' : 'inviteLapsed')}
            </Notice>
          ) : full ? (
            <Notice action={<StudioPlanLink from="team" />}>
              {t(notice ? 'fullClosed' : 'full')}
            </Notice>
          ) : (
            <EmailForm
              label={t('email')}
              hint={invites('hint')}
              submitLabel={t('invite')}
              onSubmit={async (email) => {
                await api(`${base}/invites`, { method: 'POST', body: { email } });
                toast({ message: invites('sent', { email }) });
                await refresh();
              }}
            />
          )}
        </Section>
      ) : (
        <Section title={t('leaveTitle')} description={t('leaveHint')}>
          <div>
            <ConfirmDialog
              trigger={<Button variant="destructive">{t('leave')}</Button>}
              title={t('leaveConfirmTitle')}
              description={t('leaveBody')}
              confirmLabel={t('leave')}
              onConfirm={async () => {
                await act(`${base}/me`, { method: 'DELETE' });
                // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- a full load drops cached studio data
                window.location.assign('/app');
              }}
            />
          </div>
        </Section>
      )}
    </>
  );
}
