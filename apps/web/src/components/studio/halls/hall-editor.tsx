'use client';

import type { HallDto } from '@wp/core/contracts/halls';
import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { Editor } from '@/components/seating/editor';
import { api } from '@/lib/api/client';
import { FloorEngine } from '@/lib/floor/engine';
import { templateFloorAdapter } from './template-adapter';

/** The browser refuses to keep a larger request alive past the page. */
const KEEPALIVE_BYTES = 60_000;

export function HallEditor({
  studioId,
  hall,
  canWrite,
}: {
  studioId: string;
  hall: HallDto;
  canWrite: boolean;
}) {
  const t = useTranslations('studio.halls.editor');
  const [engine] = useState(() => {
    const adapter = templateFloorAdapter(hall, {
      canWrite,
      save: (body) =>
        api(`/studios/${studioId}/halls/${hall.id}`, {
          method: 'PATCH',
          body,
          keepalive: new TextEncoder().encode(JSON.stringify(body)).length < KEEPALIVE_BYTES,
        }),
    });
    return new FloorEngine(adapter, adapter.initial);
  });

  useEffect(() => engine.connect(), [engine]);

  return (
    <Editor
      engine={engine}
      title={hall.name}
      backHref="/studio/halls"
      events={[]}
      eventId=""
      onEventChange={() => {}}
      versionsKey={[]}
      hints={{ phone: t('phoneHint'), canvas: t('canvasHelp') }}
    />
  );
}
