'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { LIMITS } from '@wp/config/limits';
import type { Locale } from '@wp/config/locales';
import type { MeResponse } from '@wp/core/contracts/auth';
import type { AccountBlockerDto, AccountPrivacyDto } from '@wp/core/contracts/privacy';
import type { WeddingSummaryDto } from '@wp/core/contracts/wedding';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { studiosGoing } from './studios-going';
import { Block } from '@/components/settings/account/block';
import { Button, TextLink } from '@/components/ui/button';
import { InlineError, Notice } from '@/components/ui/inline-error';
import { Skeleton } from '@/components/ui/skeleton';
import { useToast } from '@/components/ui/toast';
import { api } from '@/lib/api/client';
import { longDate } from '@/lib/format';
import { useErrorText } from '@/lib/query/use-error-text';
import { DeleteDialog } from './delete-dialog';
import { ExportButton } from './export-button';

const PATH = '/privacy/account';

export function AccountPrivacy() {
  const t = useTranslations('privacy');
  const common = useTranslations('common');
  const locale = useLocale() as Locale;
  const router = useRouter();
  const toast = useToast();
  const client = useQueryClient();
  const errorText = useErrorText();
  const state = useQuery({
    queryKey: ['privacy', 'account'],
    queryFn: ({ signal }) => api<AccountPrivacyDto>(PATH, { signal }),
    staleTime: 0,
  });
  const changed = () => {
    void client.invalidateQueries({ queryKey: ['privacy', 'account'] });
    router.refresh();
  };
  const me = useQuery({
    queryKey: ['auth', 'me'],
    queryFn: ({ signal }) => api<MeResponse>('/auth/me', { signal }),
  });
  const going = studiosGoing(me.data?.studios ?? [], state.data?.blockers ?? []);
  const studioToo = going.length
    ? t('account.studioToo', { names: going.map((studio) => studio.name).join(', ') })
    : null;
  const keep = useMutation({
    mutationFn: () => api(`${PATH}/deletion`, { method: 'DELETE' }),
    onSuccess: () => {
      toast({ message: t('account.kept') });
      changed();
    },
  });

  return (
    <>
      <Block title={t('export.title')}>
        <p className="text-text-secondary">{t('export.account')}</p>
        <ExportButton path={`${PATH}/export`} sensitive />
      </Block>

      <Block title={t('account.title')}>
        {state.isError ? (
          <InlineError
            action={
              <Button size="sm" loading={state.isFetching} onClick={() => void state.refetch()}>
                {common('retry')}
              </Button>
            }
          >
            {errorText(state.error)}
          </InlineError>
        ) : state.isPending ? (
          <Skeleton className="h-11 w-full" />
        ) : state.data.deletion ? (
          <>
            <Notice tone="warn" role="status">
              {t('account.scheduled', {
                date: longDate(state.data.deletion.executeAt.slice(0, 10), locale),
              })}
            </Notice>
            <Button loading={keep.isPending} onClick={() => keep.mutate()}>
              {t('account.keep')}
            </Button>
          </>
        ) : (
          <>
            <p className="text-text-secondary">
              {t('account.body', { days: LIMITS.deletionGraceDays })}
            </p>
            {studioToo ? <Notice tone="warn">{studioToo}</Notice> : null}
            {state.data.blockers.length > 0 ? (
              <Blockers blockers={state.data.blockers} />
            ) : (
              <DeleteDialog
                path={`${PATH}/deletion`}
                trigger={t('account.button')}
                title={t('account.dialogTitle')}
                description={[
                  studioToo,
                  t('account.dialogBody', { days: LIMITS.deletionGraceDays }),
                ]
                  .filter(Boolean)
                  .join(' ')}
                confirmLabel={t('account.confirm')}
                onDone={changed}
                onRefused={changed}
              />
            )}
          </>
        )}
      </Block>
    </>
  );
}

/** Why the account cannot go yet, each with the place where it is solved. */
function Blockers({ blockers }: { blockers: readonly AccountBlockerDto[] }) {
  const t = useTranslations('privacy.account');
  const common = useTranslations('common');
  const me = useQuery({
    queryKey: ['auth', 'me'],
    queryFn: ({ signal }) => api<MeResponse>('/auth/me', { signal }),
  });
  const weddings = useQuery({
    queryKey: ['weddings'],
    queryFn: ({ signal }) => api<{ weddings: WeddingSummaryDto[] }>('/weddings', { signal }),
  });
  const weddingOf = (id: string) => weddings.data?.weddings.find((w) => w.id === id);
  const nameOf = (reason: AccountBlockerDto['reason'], id: string) => {
    if (reason === 'sole_owner') {
      const wedding = weddingOf(id);
      return wedding
        ? `${wedding.partner1Name} ${common('and')} ${wedding.partner2Name}`
        : t('unnamed');
    }
    return me.data?.studios.find((studio) => studio.id === id)?.name ?? t('unnamed');
  };
  const href = (reason: AccountBlockerDto['reason'], id: string) =>
    reason === 'sole_owner'
      ? `/app/w/${id}/settings/wedding`
      : reason === 'subscription'
        ? '/studio/billing'
        : '/studio/team';
  // A studio's wedding without a couple has no partner to invite. An organiser may have many,
  // so they are explained once and listed.
  const coupleless = blockers
    .flatMap(({ reason, ids }) => (reason === 'sole_owner' ? ids : []))
    .filter((id) => weddingOf(id)?.role === 'studio');
  return (
    <div className="grid w-full gap-2">
      <p className="font-medium">{t('blockedTitle')}</p>
      <ul className="border-t border-line">
        {blockers.flatMap(({ reason, ids }) =>
          ids
            .filter((id) => !coupleless.includes(id))
            .map((id) => (
              <li key={`${reason}-${id}`} className="border-b border-line py-2">
                <p>{t(`blockers.${reason}`, { name: nameOf(reason, id) })}</p>
                <TextLink href={href(reason, id)}>{t(`open.${reason}`)}</TextLink>
              </li>
            )),
        )}
        {coupleless.length > 0 ? (
          <li className="border-b border-line py-2">
            <p>{t('blockers.no_couple')}</p>
            <ul>
              {coupleless.map((id) => (
                <li key={id} className="wrap-anywhere">
                  <TextLink href={href('sole_owner', id)}>{nameOf('sole_owner', id)}</TextLink>
                </li>
              ))}
            </ul>
          </li>
        ) : null}
      </ul>
    </div>
  );
}
