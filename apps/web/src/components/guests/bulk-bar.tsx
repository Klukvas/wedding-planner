'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { BulkMarkResultDto } from '@wp/core/contracts/delivery';
import type { EventDto } from '@wp/core/contracts/events';
import type {
  BulkGuestsInput,
  BulkResultDto,
  GuestRemovalImpact,
  HouseholdDto,
} from '@wp/core/contracts/guests';
import { CalendarPlus, Check, Combine, Split, Tags, Trash2, X } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';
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
import { isTyping } from './focus';
import { CHANNELS, type Channel } from './model';
import { useReadGuests, useRefreshGuests, weddingPath } from './queries';
import { RemovalImpact } from './removal-impact';
import { confirmRemoval, deleteOnce, once, restoreMissing } from './removal';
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
  onReselect,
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
  /** Ticks these again, to repeat an action on them. */
  onReselect: (ids: string[]) => void;
  /** Present when the selection can be split or merged. */
  onSplit?: () => void;
  onMerge?: () => void;
}) {
  const t = useTranslations('guests');
  const common = useTranslations('common');
  const label = useEventLabel();
  const toast = useToast();
  const client = useQueryClient();
  const refresh = useRefreshGuests(weddingId);
  const readList = useReadGuests(weddingId);
  const householdIds = households.map((h) => h.id);
  const count = households.length;

  const [dialog, setDialog] = useState<'events' | 'tags' | null>(null);
  const [eventIds, setEventIds] = useState<string[]>([]);
  const [add, setAdd] = useState('');
  const [remove, setRemove] = useState<string[]>([]);
  const [confirm, setConfirm] = useState<{
    kind: 'delete' | 'uninvite';
    impact: GuestRemovalImpact;
    /** Those the question was asked about, whatever is ticked by then. */
    ids: string[];
  } | null>(null);
  /** What is ticked now; null once the bar is gone. */
  const ticked = useRef<string | null>(null);
  useEffect(() => {
    ticked.current = householdIds.join();
    return () => {
      ticked.current = null;
    };
  });
  const known = [...new Set(households.flatMap((h) => h.guests.flatMap((g) => g.tags)))].sort();

  const send = (body: BulkGuestsInput) =>
    api<BulkResultDto>(`${weddingPath(weddingId)}/guests/bulk`, { method: 'POST', body });

  const restoring = useRef(false);
  // Not the mutation's own flag: a double click arrives before it is rendered.
  const sending = useRef(false);
  const undo = async (ids: string[]) => {
    if (restoring.current) return;
    restoring.current = true;
    const id = `bulk-${ids.join()}`;
    try {
      await restoreMissing(
        ids,
        (missing) => send({ action: 'restore', householdIds: [...missing] }),
        readList,
      );
    } catch {
      toast({
        id,
        tone: 'error',
        message: t('bulk.failed'),
        action: { label: t('retry'), onClick: once(() => void undo(ids)) },
      });
      return;
    } finally {
      restoring.current = false;
    }
    await refresh();
    toast({ id, message: common('saved') });
    onRestored(ids);
  };

  const bulk = useMutation({
    mutationFn: async (body: BulkGuestsInput) => {
      if (body.action !== 'delete') return void (await send(body));
      await deleteOnce({ client, weddingId }, body.householdIds ?? [], () => send(body), readList);
    },
    meta: { silent: true },
    onSettled: () => {
      sending.current = false;
    },
    onSuccess: async (_result, body) => {
      await refresh();
      if (body.action === 'delete') {
        const ids = body.householdIds ?? [];
        onClear(ids);
        toast({
          id: `bulk-${ids.join()}`,
          message: t('bulk.deleted', { count: ids.length }),
          action: { label: t('undo'), onClick: once(() => void undo(ids)) },
        });
      } else {
        setDialog(null);
        toast({ message: common('saved') });
      }
    },
    onError: (error, body) => {
      const ids = body.householdIds ?? [];
      if (error instanceof ApiError && error.code === 'confirmation_required') {
        const impact = error.details as GuestRemovalImpact;
        const kind = body.action === 'delete' ? 'delete' : 'uninvite';
        // A late question must not break in on whatever the person went on to.
        const movedOn =
          body.action === 'delete' &&
          !body.confirm &&
          (ticked.current !== ids.join() ||
            isTyping(document.activeElement) ||
            document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"]') !==
              null);
        if (movedOn) {
          toast({
            id: `bulk-${ids.join()}`,
            tone: 'error',
            message: t('bulk.held'),
            action: { label: t('bulk.reselect'), onClick: once(() => onReselect(ids)) },
          });
          return;
        }
        setDialog(null);
        setConfirm({ kind, impact, ids });
        return;
      }
      toast({ id: `bulk-${ids.join()}`, tone: 'error', message: t('bulk.failed') });
    },
  });
  // Until it is answered, nothing else is started on households that may be going.
  const deleting = bulk.isPending && bulk.variables?.action === 'delete';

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
            disabled={deleting}
            size="sm"
          />
        ) : null}
        {onMerge ? (
          <IconButton
            icon={Combine}
            label={t('merge.open')}
            className="order-3 md:order-none"
            onClick={onMerge}
            disabled={deleting}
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
                disabled={deleting}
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
            disabled={deleting}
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
          disabled={deleting}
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
            loading={deleting}
            onClick={() => {
              if (sending.current) return;
              sending.current = true;
              bulk.mutate({ action: 'delete', householdIds });
            }}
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
        title={t(confirm?.kind === 'delete' ? 'removal.title' : 'seatedTitle')}
        description={
          confirm?.kind === 'delete' ? (
            <RemovalImpact impact={confirm.impact} />
          ) : (
            t('seatedBody', { seats: confirm?.impact.seats ?? 0 })
          )
        }
        confirmLabel={t(confirm?.kind === 'uninvite' ? 'bulk.uninvite' : 'bulk.delete')}
        onConfirm={() =>
          confirm
            ? bulk.mutateAsync(
                confirm.kind === 'uninvite'
                  ? { action: 'uninvite', householdIds: confirm.ids, eventIds, confirm: true }
                  : {
                      action: 'delete',
                      householdIds: confirm.ids,
                      ...confirmRemoval(confirm.impact),
                    },
              )
            : undefined
        }
      />
    </>
  );
}
