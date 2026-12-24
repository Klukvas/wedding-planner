'use client';

import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { cx } from '@/components/ui/cx';
import type { Channels } from './use-channels';

/** "Did it go?" — nothing on a web page can know that, so the person says. */
export function PendingPrompt({ channels, className }: { channels: Channels; className?: string }) {
  const t = useTranslations('send.pending');
  if (!channels.pending) return null;
  return (
    <div
      role="status"
      className={cx(
        'rounded-l border border-line-strong bg-accent-soft p-3 transition-[opacity,translate] duration-(--duration-sheet) ease-spring-sheet starting:translate-y-2 starting:opacity-0',
        className,
      )}
    >
      {channels.pending.channel === 'copy' ? (
        <p className="mb-1 text-small text-text-secondary">{t('copied')}</p>
      ) : null}
      <p className="font-medium wrap-anywhere">{t('question', { name: channels.pending.name })}</p>
      <div className="mt-2 flex flex-wrap gap-2">
        <Button
          variant="primary"
          loading={channels.mark.isPending}
          onClick={() => void channels.confirm().catch(() => undefined)}
        >
          {t('yes')}
        </Button>
        <Button variant="quiet" onClick={channels.dismiss}>
          {t('no')}
        </Button>
      </div>
    </div>
  );
}
