'use client';

import type { HallDto } from '@wp/core/contracts/halls';
import { useTranslations } from 'next-intl';
import { useCallback, useEffect, useState } from 'react';
import { Editor } from '@/components/seating/editor';
import { ButtonLink } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Spinner } from '@/components/ui/spinner';
import { useToast } from '@/components/ui/toast';
import { api } from '@/lib/api/client';
import { FloorEngine } from '@/lib/floor/engine';
import { deadline } from '@/lib/floor/failure';
import { useErrorText } from '@/lib/query/use-error-text';
import { templateFloorAdapter } from './template-adapter';

/** The browser refuses to keep a larger request alive past the page. */
const KEEPALIVE_BYTES = 60_000;

/** Saves still on their way from an editor that was left; the next visit reads after them. */
const leaving = new Map<string, Promise<unknown>>();

export function HallEditor({
  studioId,
  hallId,
  canWrite,
}: {
  studioId: string;
  hallId: string;
  canWrite: boolean;
}) {
  const t = useTranslations('studio.halls');
  const errorText = useErrorText();
  const toast = useToast();
  const path = `/studios/${studioId}/halls/${hallId}`;
  const [loaded, setLoaded] = useState<{ hall: HallDto; copy: number } | null>(null);
  const [failure, setFailure] = useState<unknown>(null);

  // A server page may come out of the router's cache, so every visit reads the hall itself.
  useEffect(() => {
    let live = true;
    Promise.resolve(leaving.get(hallId))
      .then(() => api<HallDto>(path))
      .then(
        (hall) => live && setLoaded({ hall, copy: 0 }),
        (error: unknown) => live && setFailure(error),
      );
    return () => {
      live = false;
    };
  }, [hallId, path]);

  const replace = useCallback(
    (hall: HallDto, dropped: number) => {
      setLoaded((previous) => ({ hall, copy: (previous?.copy ?? 0) + 1 }));
      toast({
        id: 'hall-conflict',
        tone: 'error',
        message: t('editor.conflict', { name: hall.name, count: dropped }),
      });
    },
    [t, toast],
  );

  if (loaded) {
    return (
      <TemplateEditor
        key={loaded.copy}
        path={path}
        hall={loaded.hall}
        canWrite={canWrite}
        onConflict={replace}
      />
    );
  }
  if (failure) {
    return (
      <EmptyState
        title={t('title')}
        description={errorText(failure)}
        level={1}
        action={<ButtonLink href="/studio/halls">{t('all')}</ButtonLink>}
      />
    );
  }
  return (
    <p className="flex justify-center py-16">
      <Spinner />
    </p>
  );
}

function TemplateEditor({
  path,
  hall,
  canWrite,
  onConflict,
}: {
  path: string;
  hall: HallDto;
  canWrite: boolean;
  onConflict: (theirs: HallDto, dropped: number) => void;
}) {
  const t = useTranslations('studio.halls.editor');
  const [engine] = useState(() => {
    const adapter = templateFloorAdapter(hall, {
      canWrite,
      onConflict: (theirs) => onConflict(theirs, created.unsaved()),
      save: (body, revision) =>
        api<HallDto>(path, {
          method: 'PATCH',
          body,
          headers: { 'if-match': `${revision}` },
          keepalive: new TextEncoder().encode(JSON.stringify(body)).length < KEEPALIVE_BYTES,
          signal: deadline(),
        }),
    });
    const created: FloorEngine = new FloorEngine(adapter, adapter.initial);
    return created;
  });

  // Never disconnected: changes still queued when the editor is left have to be saved too.
  useEffect(() => () => void leaving.set(hall.id, engine.settled()), [engine, hall.id]);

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
