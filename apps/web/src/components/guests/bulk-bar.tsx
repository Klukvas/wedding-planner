'use client';

import { useMutation } from '@tanstack/react-query';
import type { BulkMarkResultDto } from '@wp/core/contracts/delivery';
import type { EventDto } from '@wp/core/contracts/events';
import type { BulkGuestsInput, BulkResultDto, HouseholdDto } from '@wp/core/contracts/guests';
import { CalendarPlus, Check, Combine, Split, Tags, Trash2, X } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { ConfirmDialog, Dialog } from '@/components/ui/dialog';
import { Field } from '@/components/ui/field';
import { IconButton } from '@/components/ui/icon-button';
import { Input } from '@/components/ui/input';
import { Menu, MenuItem } from '@/components/ui/menu';
import { useToast } from '@/components/ui/toast';
import { api } from '@/lib/api/client';
import { ApiError } from '@/lib/api/error';
import { CHANNELS, type Channel } from './model';
import { useRefreshGuests, weddingPath } from './queries';
import { parseTags } from './tags';
import { useEventLabel } from './toolbar';

export function BulkBar({
  weddingId,
  households,
  events,
  canDelete,
  canSend,
  onClear,
  onRestored,
  onSplit,
  onMerge,
}: {
  weddingId: string;
  /** The ticked households. */
  households: readonly HouseholdDto[];
  events: readonly EventDto[];
  canDelete: boolean;
  canSend: boolean;
  /** The bar goes away; `gone` names the households that were deleted with it. */
  onClear: (gone?: string[]) => void;
  /** A bulk deletion was undone. */
  onRestored: (ids: string[]) => void;
  /** Present when the selection can be split or merged. */
  onSplit?: () => void;
  onMerge?: () => void;
}) {
  const t = useTranslations('guests');
  const common = useTranslations('common');
  const label = useEventLabel();
  const toast = useToast();
  const refresh = useRefreshGuests(weddingId);
  const householdIds = households.map((h) => h.id);
  const count = households.length;

  const [dialog, setDialog] = useState<'events' | 'tags' | null>(null);
  const [eventIds, setEventIds] = useState<string[]>([]);
  const [add, setAdd] = useState('');
  const [remove, setRemove] = useState<string[]>([]);
  const [confirm, setConfirm] = useState<{ kind: 'delete' | 'uninvite'; seats: number } | null>(
    null,
  );
  const known = [...new Set(households.flatMap((h) => h.guests.flatMap((g) => g.tags)))].sort();

  const send = (body: BulkGuestsInput) =>
    api<BulkResultDto>(`${weddingPath(weddingId)}/guests/bulk`, { method: 'POST', body });

  const bulk = useMutation({
    mutationFn: send,
    meta: { silent: true },
    onSuccess: async (_result, body) => {
      await refresh();
      setDialog(null);
      if (body.action === 'delete') {
        const ids = body.householdIds ?? [];
        onClear(ids);
        toast({
          message: t('bulk.deleted', { count: ids.length }),
          action: {
            label: t('undo'),
            onClick: () =>
              void send({ action: 'restore', householdIds: ids })
                .then(() => refresh())
                .then(() => onRestored(ids)),
          },
        });
      } else toast({ message: common('saved') });
    },
    onError: (error, body) => {
      if (error instanceof ApiError && error.code === 'confirmation_required') {
        const seats = (error.details as { seats?: number } | undefined)?.seats ?? 0;
        setDialog(null);
        setConfirm({ kind: body.action === 'delete' ? 'delete' : 'uninvite', seats });
        return;
      }
      toast({ tone: 'error', message: t('bulk.failed') });
    },
  });

  const mark = useMutation({
    mutationFn: (channel: Channel) =>
      api<BulkMarkResultDto>(`${weddingPath(weddingId)}/delivery/mark-sent`, {
        method: 'POST',
        body: { householdIds, channel },
      }),
    onSuccess: (result) => {
      toast({ message: t('bulk.marked', { count: result.marked }) });
      // A withdrawn link is never silently replaced.
      if (result.skipped.length > 0) {
        toast({
          tone: 'error',
          message: t('bulk.skippedRevoked', { count: result.skipped.length }),
        });
      }
      onClear();
    },
    onSettled: () => refresh(),
  });

  const invite = (action: 'invite' | 'uninvite', confirmed = false) =>
    bulk.mutate(
      action === 'invite'
        ? { action, householdIds, eventIds }
        : { action, householdIds, eventIds, confirm: confirmed },
    );

  return (
    <>
      <div
        role="region"
        aria-label={t('bulk.label')}
        className="fixed inset-x-2 bottom-[calc(var(--tabbar-height)+8px+env(safe-area-inset-bottom))] z-20 flex flex-wrap items-center gap-1 rounded-l border border-line-strong bg-accent-soft p-2 shadow-lift md:sticky md:inset-x-auto md:top-2 md:bottom-auto md:mb-3 md:gap-2 md:px-3 md:shadow-none"
      >
        <IconButton icon={X} label={t('bulk.clear')} onClick={() => onClear()} size="sm" />
        <span className="mr-auto text-small tabular-nums" aria-live="polite">
          {t('bulk.selected', { count })}
        </span>
        {/* On a phone: who and delete on the first line, the rest on the second. */}
        <span aria-hidden="true" className="order-2 basis-full md:hidden" />
        {onSplit ? (
          <IconButton
            icon={Split}
            label={t('split.open')}
            className="order-3 md:order-none"
            onClick={onSplit}
            size="sm"
          />
        ) : null}
        {onMerge ? (
          <IconButton
            icon={Combine}
            label={t('merge.open')}
            className="order-3 md:order-none"
            onClick={onMerge}
            size="sm"
          />
        ) : null}
        {canSend ? (
          <Menu
            align="end"
            trigger={
              <Button
                size="sm"
                icon={Check}
                loading={mark.isPending}
                className="order-3 max-md:flex-1 md:order-none"
              >
                {t('bulk.markSent')}
              </Button>
            }
          >
            {CHANNELS.map((channel) => (
              <MenuItem key={channel} onSelect={() => mark.mutate(channel)}>
                {t(`channel.${channel}`)}
              </MenuItem>
            ))}
          </Menu>
        ) : null}
        {events.length > 0 ? (
          <IconButton
            icon={CalendarPlus}
            label={t('bulk.events')}
            className="order-3 md:order-none"
            onClick={() => {
              setEventIds([]);
              setDialog('events');
            }}
            size="sm"
          />
        ) : null}
        <IconButton
          icon={Tags}
          label={t('bulk.tags')}
          className="order-3 md:order-none"
          onClick={() => {
            setAdd('');
            setRemove([]);
            setDialog('tags');
          }}
          size="sm"
        />
        {canDelete ? (
          <IconButton
            icon={Trash2}
            label={t('bulk.delete')}
            size="sm"
            className="order-1 text-danger md:order-none"
            loading={bulk.isPending && bulk.variables?.action === 'delete'}
            onClick={() => bulk.mutate({ action: 'delete', householdIds })}
          />
        ) : null}
      </div>

      <Dialog
        open={dialog === 'events'}
        onOpenChange={(open) => !open && setDialog(null)}
        title={t('bulk.eventsTitle', { count })}
        description={t('bulk.eventsBody')}
        footer={
          <>
            <Button
              variant="destructive"
              disabled={eventIds.length === 0}
              onClick={() => invite('uninvite')}
            >
              {t('bulk.uninvite')}
            </Button>
            <Button
              variant="primary"
              disabled={eventIds.length === 0}
              loading={bulk.isPending}
              onClick={() => invite('invite')}
            >
              {t('bulk.invite')}
            </Button>
          </>
        }
      >
        {events.map((event) => (
          <Checkbox
            key={event.id}
            label={label(event)}
            checked={eventIds.includes(event.id)}
            onChange={(e) =>
              setEventIds((ids) =>
                e.target.checked ? [...ids, event.id] : ids.filter((id) => id !== event.id),
              )
            }
          />
        ))}
      </Dialog>

      <Dialog
        open={dialog === 'tags'}
        onOpenChange={(open) => !open && setDialog(null)}
        title={t('bulk.tagsTitle', { count })}
        footer={
          <Button
            variant="primary"
            disabled={parseTags(add).length === 0 && remove.length === 0}
            loading={bulk.isPending}
            onClick={() =>
              bulk.mutate({ action: 'tags', householdIds, add: parseTags(add), remove })
            }
          >
            {common('save')}
          </Button>
        }
      >
        <Field label={t('bulk.addTags')} hint={t('form.tagsHint')}>
          <Input value={add} onChange={(event) => setAdd(event.target.value)} />
        </Field>
        {known.length > 0 ? (
          <fieldset className="mt-4">
            <legend className="text-small text-text-secondary">{t('bulk.removeTags')}</legend>
            {known.map((tag) => (
              <Checkbox
                key={tag}
                label={tag}
                checked={remove.includes(tag)}
                onChange={(e) =>
                  setRemove((tags) =>
                    e.target.checked ? [...tags, tag] : tags.filter((x) => x !== tag),
                  )
                }
              />
            ))}
          </fieldset>
        ) : null}
      </Dialog>

      <ConfirmDialog
        open={confirm !== null}
        onOpenChange={(open) => !open && setConfirm(null)}
        title={t('seatedTitle')}
        description={t('seatedBody', { seats: confirm?.seats ?? 0 })}
        confirmLabel={t(confirm?.kind === 'uninvite' ? 'bulk.uninvite' : 'bulk.delete')}
        onConfirm={() =>
          bulk.mutateAsync(
            confirm?.kind === 'uninvite'
              ? { action: 'uninvite', householdIds, eventIds, confirm: true }
              : { action: 'delete', householdIds, confirm: true },
          )
        }
      />
    </>
  );
}
