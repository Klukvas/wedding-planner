'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { Locale } from '@wp/config/locales';
import type {
  CreateWeddingInviteInput,
  InviteDto,
  WeddingMemberDto,
  WeddingTeamDto,
} from '@wp/core/contracts/team';
import type { HelperSection } from '@wp/core/policy';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';
import { useStudioLinks } from '@/components/billing/sales-notice';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/dialog';
import { Notice } from '@/components/ui/inline-error';
import { useToast } from '@/components/ui/toast';
import { api } from '@/lib/api/client';
import { longDate, momentIn } from '@/lib/format';
import { ApiError } from '@/lib/api/error';
import { EmailForm } from './email-form';
import { HelperRow } from './helper-row';
import { InviteList } from './invite-list';
import { LeaveButton } from './leave-button';
import { useProblemText } from './problem-text';
import { Section } from './section';
import { SectionChecks } from './section-checks';
import { UnlinkStudio } from './unlink-studio';

export function AccessScreen({
  weddingId,
  initialTeam,
  asStudio,
  archived,
  timezone,
}: {
  weddingId: string;
  initialTeam: WeddingTeamDto;
  /** The reader is the organiser, not one of the couple. */
  asStudio: boolean;
  archived: boolean;
  timezone: string;
}) {
  const t = useTranslations('access');
  const locale = useLocale() as Locale;
  const router = useRouter();
  const client = useQueryClient();
  const toast = useToast();
  const problem = useProblemText();
  const [sections, setSections] = useState<HelperSection[]>([]);
  const [inviting, setInviting] = useState(false);
  const addHelper = useRef<HTMLButtonElement>(null);
  const sent = useRef(false);
  // The form leaves once the invitation is sent: focus goes back to what opened it.
  useEffect(() => {
    if (inviting || !sent.current) return;
    sent.current = false;
    addHelper.current?.focus();
  }, [inviting]);
  const queryKey = ['wedding', weddingId, 'team'];
  const base = `/weddings/${weddingId}/team`;

  const team = useQuery({
    queryKey,
    queryFn: ({ signal }) => api<WeddingTeamDto>(base, { signal }),
    initialData: initialTeam,
  }).data;
  const refresh = () => client.invalidateQueries({ queryKey });
  const report = (error: unknown) => toast({ tone: 'error', message: problem(error) });

  const invite = async (input: CreateWeddingInviteInput) => {
    try {
      await api<InviteDto>(`${base}/invites`, { method: 'POST', body: input });
    } catch (error) {
      // The only refusal a studio can meet here: the couple already asked this person.
      if (asStudio && input.kind === 'helper' && error instanceof ApiError) {
        if (error.code === 'forbidden') {
          throw new ApiError(error.code, error.status, { reason: 'couple_invited' });
        }
      }
      throw error;
    }
    toast({ message: t('invites.sent', { email: input.email }) });
    await refresh();
  };
  const resend = useMutation({
    meta: { silent: true },
    mutationFn: (item: InviteDto) =>
      api<InviteDto>(`${base}/invites/${item.id}/resend`, { method: 'POST' }),
    onSuccess: (_reply, item) => toast({ message: t('invites.sent', { email: item.email }) }),
    onError: report,
    onSettled: refresh,
  });
  const act = async (path: string, init: { method: 'DELETE' | 'PATCH'; body?: unknown }) => {
    try {
      await api(path, init);
    } catch (error) {
      report(error);
      throw error;
    } finally {
      await refresh();
    }
  };

  const listProps = {
    busyId: resend.isPending ? resend.variables?.id : undefined,
    onRevoke: team.can.remove
      ? (item: InviteDto) => act(`${base}/invites/${item.id}`, { method: 'DELETE' })
      : undefined,
  };
  const invitesOf = (kind: InviteDto['kind']) => team.invites.filter((i) => i.kind === kind);
  const couple = team.members.filter((m) => m.role === 'couple');
  const helpers = team.members.filter((m) => m.role === 'helper');
  const you = team.members.find((m) => m.you);
  const removeButton = (member: WeddingMemberDto) => (
    <ConfirmDialog
      trigger={
        <Button
          size="sm"
          variant="quiet"
          aria-label={t('members.removeFor', { name: member.name })}
        >
          {t('members.remove')}
        </Button>
      }
      title={t('members.removeTitle', { name: member.name })}
      description={t('partners.removeBody')}
      confirmLabel={t('members.remove')}
      onConfirm={() => act(`${base}/members/${member.id}`, { method: 'DELETE' })}
    />
  );
  const studioInvites = invitesOf('studio_link');
  const links = useStudioLinks();
  const closed =
    links !== 'open' && !team.studio && !asStudio && !archived && you?.role === 'couple';
  const canInviteStudio = links === 'open' && team.can.inviteStudio;

  return (
    <div>
      {archived ? <Notice className="mb-6">{t('archived')}</Notice> : null}

      <Section title={t('partners.title')} description={t('partners.description')}>
        {couple.length > 0 ? (
          <ul className="border-t border-line">
            {couple.map((member) => (
              <li key={member.id} className="flex items-center gap-4 border-b border-line py-3">
                <div className="min-w-0 flex-1">
                  <p className="flex flex-wrap items-center gap-2">
                    <span className="font-medium wrap-anywhere">{member.name}</span>
                    {member.you ? <Badge>{t('members.you')}</Badge> : null}
                  </p>
                  <p className="text-caption wrap-anywhere text-text-muted">{member.email}</p>
                </div>
                {!member.you && you?.role === 'couple' && team.can.remove
                  ? removeButton(member)
                  : null}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-text-muted">{t('partners.none')}</p>
        )}
        <InviteList
          invites={invitesOf('couple')}
          onResend={team.can.inviteCouple ? (item) => resend.mutate(item) : undefined}
          {...listProps}
        />
        {team.can.inviteCouple ? (
          <EmailForm
            label={t(asStudio ? 'partners.coupleEmail' : 'partners.email')}
            hint={t('invites.hint')}
            submitLabel={t(asStudio ? 'partners.inviteCouple' : 'partners.invite')}
            onSubmit={(email) => invite({ kind: 'couple', email })}
          />
        ) : null}
      </Section>

      <Section title={t('helpers.title')} description={t('helpers.description')}>
        {helpers.length > 0 ? (
          <ul className="border-t border-line">
            {helpers.map((member) => (
              <HelperRow
                key={member.id}
                member={member}
                note={
                  asStudio && team.can.inviteHelper && !member.editable
                    ? t('helpers.byCouple')
                    : undefined
                }
                onSave={
                  member.editable
                    ? async (value) => {
                        await act(`${base}/members/${member.id}`, {
                          method: 'PATCH',
                          body: { sections: value },
                        });
                        toast({ message: t('helpers.saved') });
                      }
                    : undefined
                }
                onRemove={
                  team.can.remove
                    ? () => act(`${base}/members/${member.id}`, { method: 'DELETE' })
                    : undefined
                }
              />
            ))}
          </ul>
        ) : !team.can.inviteHelper && invitesOf('helper').length === 0 ? (
          <p className="text-text-muted">{t('helpers.none')}</p>
        ) : null}
        <InviteList
          invites={invitesOf('helper')}
          describe={(item) =>
            item.sections.length > 0
              ? item.sections.map((section) => t(`sections.${section}.label`)).join(', ')
              : t('helpers.overviewOnly')
          }
          onResend={team.can.inviteHelper ? (item) => resend.mutate(item) : undefined}
          {...listProps}
        />
        {!team.can.inviteHelper ? null : inviting ? (
          <EmailForm
            autoFocus
            label={t('helpers.email')}
            hint={t('invites.hint')}
            submitLabel={t('helpers.invite')}
            onSubmit={async (email) => {
              await invite({ kind: 'helper', email, sections });
              setSections([]);
              sent.current = true;
              setInviting(false);
            }}
          >
            <SectionChecks legend={t('helpers.sections')} value={sections} onChange={setSections} />
          </EmailForm>
        ) : (
          <div>
            <Button ref={addHelper} onClick={() => setInviting(true)}>
              {t('helpers.add')}
            </Button>
          </div>
        )}
      </Section>

      {team.studio || closed || canInviteStudio || studioInvites.length > 0 ? (
        <Section
          title={t('organiser.title')}
          description={
            closed
              ? undefined
              : t(asStudio ? 'organiser.studioDescription' : 'organiser.description')
          }
        >
          {team.studio ? (
            <>
              <div className="border-y border-line py-3">
                <p className="font-medium wrap-anywhere">{team.studio.name}</p>
                <p className="text-caption text-text-muted tabular-nums">
                  {t(team.studio.isVenue ? 'organiser.venue' : 'organiser.studio')} ·{' '}
                  {t('organiser.since', {
                    date: longDate(team.studio.linkedAt.slice(0, 10), locale),
                  })}
                </p>
              </div>
              {team.can.unlinkStudio ? (
                <UnlinkStudio
                  weddingId={weddingId}
                  byStudio={asStudio}
                  onUnlinked={(reissued) => {
                    void client.invalidateQueries({ queryKey: ['studio'] });
                    // The studio has just given up its own access to this page.
                    if (asStudio) router.push('/studio/weddings');
                    else {
                      toast({
                        message:
                          reissued > 0
                            ? t('unlink.doneReissued', { count: reissued })
                            : t('unlink.done'),
                      });
                      void refresh();
                    }
                    router.refresh();
                  }}
                />
              ) : !asStudio && team.unlinkHeldUntil ? (
                <Notice>
                  {t('organiser.held', {
                    date: momentIn(team.unlinkHeldUntil, locale, timezone),
                  })}
                </Notice>
              ) : null}
            </>
          ) : (
            <>
              {closed ? (
                <Notice>{t(links === 'unknown' ? 'organiser.unknown' : 'organiser.closed')}</Notice>
              ) : null}
              <InviteList
                invites={studioInvites}
                onResend={canInviteStudio ? (item) => resend.mutate(item) : undefined}
                {...listProps}
              />
              {canInviteStudio && !studioInvites.some((item) => !item.expired) ? (
                <EmailForm
                  label={t('organiser.email')}
                  hint={t('organiser.emailHint')}
                  submitLabel={t('organiser.invite')}
                  onSubmit={(email) => invite({ kind: 'studio_link', email })}
                />
              ) : null}
            </>
          )}
        </Section>
      ) : null}

      {team.can.leave ? (
        <Section title={t('leave.title')} description={t('leave.body')}>
          <LeaveButton weddingId={weddingId} />
        </Section>
      ) : you?.role === 'couple' ? (
        <Section title={t('leave.title')}>
          <p className="text-text-muted">{t('leave.lastPartner')}</p>
        </Section>
      ) : null}
    </div>
  );
}
