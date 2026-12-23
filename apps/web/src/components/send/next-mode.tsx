'use client';

import * as Dialog from '@radix-ui/react-dialog';
import type { SendRowDto } from '@wp/core/contracts/delivery';
import { X } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { scrimClass } from '@/components/ui/dialog';
import { IconButton } from '@/components/ui/icon-button';
import { Meter } from '@/components/ui/meter';
import { LOCALE_NAMES } from '@/lib/locales';
import { ChannelButtons, MessagePreview } from './channel-buttons';
import type { Target } from './model';
import type { Channels } from './use-channels';

/**
 * One family at a time, the send button where the thumb already is: sixty families become sixty
 * times "send, yes, next".
 */
export function NextMode({
  queue,
  rows,
  target,
  channels,
  onClose,
}: {
  /** Fixed at the start, so marking a family does not shuffle what comes next. */
  queue: readonly string[];
  rows: readonly SendRowDto[];
  target: (row: SendRowDto) => Target;
  channels: Channels;
  onClose: () => void;
}) {
  const t = useTranslations('send');
  const common = useTranslations('common');
  const [index, setIndex] = useState(0);
  const [sent, setSent] = useState(0);
  const row = rows.find((r) => r.householdId === queue[index]);
  const current = row && target(row);
  const asking = channels.pending?.householdId === queue[index] && channels.pending !== null;

  const next = () => {
    channels.dismiss();
    setIndex((value) => value + 1);
  };
  const confirm = () =>
    void channels
      .confirm(true)
      .then(() => {
        setSent((value) => value + 1);
        setIndex((value) => value + 1);
      })
      // The mutation has already said what went wrong; the family stays on screen.
      .catch(() => undefined);

  return (
    <Dialog.Root open onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className={scrimClass} />
        <Dialog.Content
          aria-describedby={undefined}
          className="fixed inset-0 z-50 flex flex-col bg-surface outline-none md:inset-y-6 md:left-1/2 md:w-120 md:-translate-x-1/2 md:rounded-l md:shadow-lift"
        >
          <header className="border-b border-line px-4 pt-[max(12px,env(safe-area-inset-top))] md:px-6">
            <div className="flex items-center justify-between gap-3">
              <Dialog.Title className="text-small text-text-muted tabular-nums">
                {row
                  ? t('next.progress', { index: index + 1, total: queue.length })
                  : t('next.title')}
              </Dialog.Title>
              <IconButton icon={X} label={common('close')} onClick={onClose} className="-mr-2" />
            </div>
            <Meter yes={index} total={queue.length} className="mt-2 -mx-4 md:-mx-6" />
          </header>

          {row && current ? (
            <>
              <div
                key={row.householdId}
                className="min-h-0 flex-1 overflow-y-auto px-4 py-5 transition-[opacity,translate] duration-(--duration-sheet) ease-spring-sheet md:px-6 starting:translate-x-6 starting:opacity-0"
              >
                <h2 className="font-display text-display-m text-balance wrap-anywhere">
                  {row.name}
                </h2>
                <p className="mt-1 mb-4 text-small text-text-muted wrap-anywhere">
                  {[row.guestNames.join(', '), LOCALE_NAMES[row.locale].name].join(' · ')}
                </p>
                <MessagePreview target={current} lang={row.locale} />
              </div>
              <footer className="grid gap-2 border-t border-line px-4 pt-3 pb-[max(12px,env(safe-area-inset-bottom))] md:px-6">
                {asking ? (
                  <div role="status" className="grid gap-2">
                    {channels.pending?.channel === 'copy' ? (
                      <p className="text-small text-text-secondary">{t('pending.copied')}</p>
                    ) : null}
                    <p className="font-medium">{t('next.asked')}</p>
                    <Button
                      variant="primary"
                      size="lg"
                      block
                      loading={channels.mark.isPending}
                      onClick={confirm}
                    >
                      {t('next.yes')}
                    </Button>
                    <Button size="lg" block onClick={channels.dismiss}>
                      {t('next.again')}
                    </Button>
                  </div>
                ) : (
                  <ChannelButtons target={current} purpose="invitation" channels={channels} />
                )}
                <Button variant="quiet" block onClick={next}>
                  {t('next.skip')}
                </Button>
              </footer>
            </>
          ) : (
            <div className="grid flex-1 place-content-center gap-4 px-6 text-center">
              <p className="font-display text-display-l">{t('next.doneTitle')}</p>
              <p className="text-text-secondary">{t('next.done', { count: sent })}</p>
              <Button variant="primary" size="lg" onClick={onClose}>
                {t('next.back')}
              </Button>
            </div>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
