'use client';

import type { HallDto } from '@wp/core/contracts/halls';
import { Copy, MoreHorizontal, Pencil, Plus, Trash2 } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { StudioPlanLink } from '@/components/billing/studio-plan-link';
import { useProblemText } from '@/components/access/problem-text';
import { Button, ButtonLink } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/dialog';
import { EmptyState } from '@/components/ui/empty-state';
import { IconButton } from '@/components/ui/icon-button';
import { Notice } from '@/components/ui/inline-error';
import { Menu, MenuItem } from '@/components/ui/menu';
import { PageHeader } from '@/components/ui/page-header';
import { useToast } from '@/components/ui/toast';
import { api } from '@/lib/api/client';
import { ApiError } from '@/lib/api/error';
import { HallDialogs, type HallDialog } from './dialogs';
import { HallThumbnail } from './thumbnail';

export function HallsScreen({
  studioId,
  halls,
  included,
  writable,
}: {
  studioId: string;
  halls: readonly HallDto[];
  /** Whether the plan includes templates. */
  included: boolean;
  writable: boolean;
}) {
  const t = useTranslations('studio.halls');
  const router = useRouter();
  const toast = useToast();
  const problem = useProblemText();
  const [dialog, setDialog] = useState<HallDialog | null>(null);
  const [removing, setRemoving] = useState<HallDto | null>(null);
  const can = included && writable;
  /** The list as it is now: after a refusal a second attempt needs the new revision. */
  const latest = (hall: HallDto) => halls.find((item) => item.id === hall.id) ?? hall;

  const duplicate = async (hall: HallDto) => {
    try {
      // The card may be older than the hall it shows.
      const { widthCm, heightCm, gridCm, parts, elements } = await api<HallDto>(
        `/studios/${studioId}/halls/${hall.id}`,
      );
      await api(`/studios/${studioId}/halls`, {
        method: 'POST',
        body: {
          name: t('copyName', { name: hall.name }).slice(0, 80),
          widthCm,
          heightCm,
          gridCm,
          parts,
          elements,
        },
      });
      toast({ message: t('duplicated') });
      router.refresh();
    } catch (error) {
      toast({ tone: 'error', message: problem(error) });
    }
  };
  const actions = can ? (
    <>
      <Button onClick={() => setDialog({ kind: 'fromWedding' })}>{t('fromWedding')}</Button>
      <Button variant="primary" icon={Plus} onClick={() => setDialog({ kind: 'create' })}>
        {t('new')}
      </Button>
    </>
  ) : undefined;

  return (
    <>
      <PageHeader
        title={t('title')}
        description={t('description')}
        actions={halls.length > 0 ? actions : undefined}
      />
      {included || !writable ? null : (
        <Notice className="mb-6 max-w-2xl" action={<StudioPlanLink from="halls" />}>
          {t('planNotice')}
        </Notice>
      )}

      {halls.length === 0 ? (
        can ? (
          <EmptyState
            title={t('emptyTitle')}
            description={t('emptyBody')}
            action={
              <Button variant="primary" icon={Plus} onClick={() => setDialog({ kind: 'create' })}>
                {t('new')}
              </Button>
            }
            alternative={
              <Button variant="quiet" onClick={() => setDialog({ kind: 'fromWedding' })}>
                {t('fromWedding')}
              </Button>
            }
          />
        ) : (
          <p className="text-text-muted">{t('noneYet')}</p>
        )
      ) : (
        <ul className="grid grid-cols-[repeat(auto-fill,minmax(18rem,1fr))] gap-x-6 gap-y-8">
          {halls.map((hall) => (
            <li key={hall.id} className="flex min-w-0 flex-col">
              <div className="h-56 border border-line bg-surface p-3">
                <HallThumbnail {...hall} label={t('planOf', { name: hall.name })} />
              </div>
              <div className="mt-2 flex items-start gap-2">
                <div className="min-w-0 flex-1">
                  <h2 className="font-medium wrap-anywhere">{hall.name}</h2>
                  <p className="text-caption text-text-muted tabular-nums">
                    {t('counts', { tables: hall.tables, seats: hall.seats })} ·{' '}
                    {t('size', { width: hall.widthCm / 100, length: hall.heightCm / 100 })}
                  </p>
                </div>
                <Menu
                  align="end"
                  trigger={
                    <IconButton
                      size="sm"
                      icon={MoreHorizontal}
                      label={t('actionsFor', { name: hall.name })}
                    />
                  }
                >
                  {can ? (
                    <>
                      <MenuItem icon={Pencil} onSelect={() => setDialog({ kind: 'rename', hall })}>
                        {t('rename')}
                      </MenuItem>
                      <MenuItem icon={Copy} onSelect={() => void duplicate(hall)}>
                        {t('duplicate')}
                      </MenuItem>
                    </>
                  ) : null}
                  <MenuItem
                    icon={Trash2}
                    tone="danger"
                    disabled={!writable}
                    onSelect={() => setRemoving(hall)}
                  >
                    {t('delete')}
                  </MenuItem>
                </Menu>
              </div>
              {can ? (
                <div className="mt-2 flex flex-wrap gap-2">
                  <Button
                    size="sm"
                    onClick={() => setDialog({ kind: 'apply', hall })}
                    aria-label={t('applyFor', { name: hall.name })}
                  >
                    {t('applyToWedding')}
                  </Button>
                  <ButtonLink size="sm" variant="quiet" href={`/studio/halls/${hall.id}`}>
                    {t('edit')}
                  </ButtonLink>
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      )}

      <HallDialogs
        studioId={studioId}
        dialog={dialog && 'hall' in dialog ? { ...dialog, hall: latest(dialog.hall) } : dialog}
        onClose={() => setDialog(null)}
        onDone={() => router.refresh()}
      />
      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(open) => !open && setRemoving(null)}
        title={t('deleteTitle', { name: removing?.name ?? '' })}
        description={t('deleteBody')}
        confirmLabel={t('deleteConfirm')}
        onConfirm={async () => {
          const hall = latest(removing!);
          try {
            await api(`/studios/${studioId}/halls/${hall.id}`, {
              method: 'DELETE',
              headers: { 'if-match': `${hall.revision}` },
            });
          } catch (error) {
            const stale = error instanceof ApiError && error.code === 'stale_version';
            toast({ tone: 'error', message: stale ? t('stale') : problem(error) });
            if (stale) router.refresh();
            throw error;
          }
          router.refresh();
        }}
      />
    </>
  );
}
