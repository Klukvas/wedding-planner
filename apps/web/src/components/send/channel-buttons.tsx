'use client';

import { Copy, Share2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { MESSENGERS } from '@/components/guests/messengers';
import type { Purpose, Target } from './model';
import { useNativeShare, type Channels } from './use-channels';

export function ChannelButtons({
  target,
  purpose,
  channels,
  children,
}: {
  target: Target;
  purpose: Purpose;
  channels: Channels;
  /** The e-mail button, where there is one. */
  children?: React.ReactNode;
}) {
  const t = useTranslations('send');
  const names = useTranslations('guests.channel');
  const share = useNativeShare();
  return (
    <div className="grid gap-2">
      {share ? (
        <Button
          variant="primary"
          size="lg"
          block
          icon={Share2}
          onClick={() => void channels.open(target, 'share', purpose)}
        >
          {t('share')}
        </Button>
      ) : null}
      <div className="grid grid-cols-2 gap-2 min-[420px]:grid-cols-3">
        {MESSENGERS.map((messenger) => (
          <Button key={messenger} onClick={() => void channels.open(target, messenger, purpose)}>
            {names(messenger)}
          </Button>
        ))}
        <Button icon={Copy} onClick={() => void channels.open(target, 'copy', purpose)}>
          {t('copyMessage')}
        </Button>
        {children}
      </div>
    </div>
  );
}

/** The message as the family will receive it. */
export function MessagePreview({ target, lang }: { target: Target; lang: string }) {
  const t = useTranslations('send');
  if (!target.text || !target.url) return null;
  return (
    <figure className="rounded-m border border-line bg-bg p-4">
      <figcaption className="mb-2 text-caption tracking-[0.12em] text-text-muted uppercase">
        {t('preview')}
      </figcaption>
      <p lang={lang} className="whitespace-pre-line wrap-anywhere">
        {target.text}
      </p>
      <p className="mt-2 text-small break-all text-text-muted">
        {target.url.replace(/^https?:\/\//, '')}
      </p>
    </figure>
  );
}
