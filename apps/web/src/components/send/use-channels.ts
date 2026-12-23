'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { BulkMarkResultDto } from '@wp/core/contracts/delivery';
import { useTranslations } from 'next-intl';
import { useCallback, useState, useSyncExternalStore } from 'react';
import { guestKeys } from '@/components/guests/queries';
import { useToast } from '@/components/ui/toast';
import { api } from '@/lib/api/client';
import { readDraft, useDraft } from '@/lib/query/draft';
import type { Channel, Purpose, Target } from './model';

export const sendKeys = {
  all: (weddingId: string) => ['send', weddingId] as const,
  board: (weddingId: string) => ['send', weddingId, 'board'] as const,
  reminders: (weddingId: string) => ['send', weddingId, 'reminders'] as const,
  site: (weddingId: string) => ['send', weddingId, 'site'] as const,
};

const never = () => () => {};
/** The share sheet is the shortest way only where there is a finger to use it. */
export const useNativeShare = () =>
  useSyncExternalStore(
    never,
    () => 'share' in navigator && window.matchMedia('(pointer: coarse)').matches,
    () => false,
  );

export interface Pending {
  householdId: string;
  name: string;
  channel: Channel;
  purpose: Purpose;
}

const VIBER_WAIT_MS = 1500;

/** Opens the chosen way of sending and remembers for whom, to ask "sent?" on the way back. */
export function useChannels(weddingId: string) {
  const t = useTranslations('send');
  const toast = useToast();
  const client = useQueryClient();
  const key = `send:${weddingId}`;
  // Switching to a messenger may get the page unloaded; the question survives it.
  const [pending, setPending] = useState<Pending | null>(() => readDraft<Pending>(key));
  const forget = useDraft(key, pending, pending !== null);
  const dismiss = useCallback(() => {
    forget();
    setPending(null);
  }, [forget]);

  const refresh = useCallback(() => {
    void client.invalidateQueries({ queryKey: guestKeys.all(weddingId) });
    return client.invalidateQueries({ queryKey: sendKeys.all(weddingId) });
  }, [client, weddingId]);

  const mark = useMutation({
    mutationFn: ({
      householdIds,
      channel,
      purpose,
    }: {
      householdIds: string[];
      channel: Channel;
      purpose: Purpose;
      /** One-by-one sending shows its own progress; a toast would cover the next button. */
      quiet?: boolean;
    }) =>
      api<BulkMarkResultDto>(`/weddings/${weddingId}/delivery/mark-sent`, {
        method: 'POST',
        body: { householdIds, channel, purpose },
      }),
    onSuccess: async (result, { quiet }) => {
      await refresh();
      if (!quiet) toast({ id: 'sent', message: t('marked', { count: result.marked }) });
      if (result.skipped.length > 0) {
        toast({ tone: 'error', message: t('markSkipped', { count: result.skipped.length }) });
      }
    },
  });

  // Success is said by the "sent?" question itself, which appears where the toast would.
  const copy = async (value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      return true;
    } catch {
      toast({ id: 'copy', tone: 'error', message: t('copyFailed') });
      return false;
    }
  };

  const open = async (target: Target, channel: Channel, purpose: Purpose) => {
    const { links, householdId, name } = target;
    if (!links) return;
    const sent = () => setPending({ householdId, name, channel, purpose });
    switch (channel) {
      case 'share':
        try {
          await navigator.share(links.share);
          sent();
        } catch {
          // Closing the share sheet is not a failure.
        }
        return;
      case 'copy':
        if (await copy(links.copy)) sent();
        return;
      case 'telegram':
      case 'whatsapp':
        window.open(links[channel], '_blank', 'noopener,noreferrer');
        sent();
        return;
      case 'viber': {
        // Viber has no web page: if the window is still here a moment later, it did not open.
        let left = false;
        const leave = () => (left = true);
        window.addEventListener('blur', leave, { once: true });
        window.location.assign(links.viber);
        setTimeout(() => {
          window.removeEventListener('blur', leave);
          if (left || document.visibilityState === 'hidden') {
            sent();
            return;
          }
          toast({
            id: 'copy',
            message: t('viberMissing'),
            action: {
              label: t('copyText'),
              onClick: () =>
                void copy(links.copy).then((ok) => {
                  if (ok) setPending({ householdId, name, channel: 'copy', purpose });
                }),
            },
          });
        }, VIBER_WAIT_MS);
      }
    }
  };

  const confirm = (quiet = false) => {
    if (!pending) return Promise.resolve(undefined);
    const { householdId, channel, purpose } = pending;
    const body = { householdIds: [householdId], channel, purpose, quiet };
    return mark.mutateAsync(body).then((result) => {
      dismiss();
      return result;
    });
  };

  return { open, pending, confirm, dismiss, mark, refresh };
}

export type Channels = ReturnType<typeof useChannels>;
