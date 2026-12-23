'use client';

import type { InviteDto } from '@wp/core/contracts/team';
import type { Locale } from '@wp/config/locales';
import { useLocale, useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/dialog';
import { longDate } from '@/lib/format';

/** Open invitations: who, until when, send again or take back. */
export function InviteList({
  invites,
  describe,
  onResend,
  onRevoke,
  busyId,
}: {
  invites: readonly InviteDto[];
  /** Second line of a row: what the person was offered. */
  describe?: (invite: InviteDto) => ReactNode;
  /** Absent: the caller may not send. */
  onResend?: (invite: InviteDto) => void;
  onRevoke?: (invite: InviteDto) => Promise<unknown>;
  busyId?: string;
}) {
  const t = useTranslations('access.invites');
  const locale = useLocale() as Locale;
  if (invites.length === 0) return null;
  return (
    <ul className="border-t border-line">
      {invites.map((invite) => (
        <li
          key={invite.id}
          className="flex flex-col gap-2 border-b border-line py-3 md:flex-row md:items-center md:gap-4"
        >
          <div className="min-w-0 flex-1">
            <p className="flex flex-wrap items-center gap-2">
              <span className="font-medium wrap-anywhere">{invite.email}</span>
              <Badge tone={invite.expired ? 'neutral' : 'warn'}>
                {t(invite.expired ? 'expired' : 'waiting')}
              </Badge>
            </p>
            <p className="text-caption text-text-muted tabular-nums">
              {describe ? <>{describe(invite)} · </> : null}
              {t(invite.expired ? 'expiredOn' : 'until', {
                date: longDate(invite.expiresAt.slice(0, 10), locale),
              })}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            {onResend ? (
              <Button
                size="sm"
                loading={busyId === invite.id}
                onClick={() => onResend(invite)}
                aria-label={t('resendTo', { email: invite.email })}
              >
                {t('resend')}
              </Button>
            ) : null}
            {onRevoke ? (
              <ConfirmDialog
                trigger={
                  <Button
                    size="sm"
                    variant="quiet"
                    aria-label={t('revokeFor', { email: invite.email })}
                  >
                    {t('revoke')}
                  </Button>
                }
                title={t('revokeTitle')}
                description={t('revokeBody', { email: invite.email })}
                confirmLabel={t('revoke')}
                onConfirm={() => onRevoke(invite)}
              />
            ) : null}
          </div>
        </li>
      ))}
    </ul>
  );
}
