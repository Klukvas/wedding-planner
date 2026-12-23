'use client';

import type { FloorPayloadDto } from '@wp/core/contracts/floor';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useEffect, useMemo, useState } from 'react';
import { EmptyState } from '@/components/ui/empty-state';
import { Spinner } from '@/components/ui/spinner';
import { FloorEngine } from '@/lib/floor/engine';
import { weddingFloorAdapter } from '@/lib/floor/http-adapter';
import { useLiveFeed } from '@/lib/query/live';
import { useErrorText } from '@/lib/query/use-error-text';
import { Editor } from './editor';
import type { EventChoice } from './top-bar';

export function SeatingPage({
  weddingId,
  eventId,
  events,
  initial,
  canCreate,
  versions,
  live,
}: {
  weddingId: string;
  eventId: string;
  events: readonly EventChoice[];
  initial: FloorPayloadDto | null;
  canCreate: boolean;
  versions: boolean;
  /** False without the right to read guests: there is no feed to follow then. */
  live: boolean;
}) {
  const t = useTranslations('seating');
  const router = useRouter();
  const errorText = useErrorText();
  const adapter = useMemo(
    () => weddingFloorAdapter(weddingId, eventId, { versions }),
    [weddingId, eventId, versions],
  );
  const [payload, setPayload] = useState(initial);
  const [failure, setFailure] = useState<unknown>(null);
  const engine = useMemo(
    () => (payload ? new FloorEngine(adapter, payload) : null),
    [adapter, payload],
  );

  // The first visit to an event draws its empty plan.
  useEffect(() => {
    if (payload || !canCreate) return;
    let alive = true;
    adapter.ensure({}).then(
      (created) => alive && setPayload(created),
      (error: unknown) => alive && setFailure(error),
    );
    return () => {
      alive = false;
    };
  }, [adapter, payload, canCreate]);

  useEffect(() => {
    if (!engine) return;
    const disconnect = engine.connect();
    // A page restored from the back button may be old.
    void engine.poll();
    return disconnect;
  }, [engine]);

  // Replies do not move the plan's revision, so a new one reads the guests again. The poll
  // goes first: it drops undo steps a co-editor has made stale.
  useLiveFeed(weddingId, () => void engine?.poll().then(() => engine.reload()), live);

  if (engine) {
    const base = `/app/w/${weddingId}`;
    return (
      <Editor
        engine={engine}
        title={t('title')}
        backHref={`${base}/overview`}
        events={events}
        eventId={eventId}
        onEventChange={(id) => router.push(`${base}/seating?event=${encodeURIComponent(id)}`)}
        versionsKey={['floor-versions', weddingId, eventId]}
      />
    );
  }
  if (failure) return <EmptyState title={t('title')} description={errorText(failure)} level={1} />;
  if (!payload && !canCreate) {
    return <EmptyState title={t('title')} description={t('notStarted')} level={1} />;
  }
  return (
    <p className="flex justify-center py-16">
      <Spinner />
    </p>
  );
}
