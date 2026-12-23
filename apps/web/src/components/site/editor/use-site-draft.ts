'use client';

import type { SiteEditorDto } from '@wp/core/contracts/site';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '@/lib/api/client';
import { ApiError } from '@/lib/api/error';
import { useUnsavedChanges } from '@/lib/unsaved';
import { applyPatch, rebase, type Patch } from './merge';

/** Long enough not to save on every letter, short enough that closing the tab rarely matters. */
const DELAY = 700;

export type SaveStatus = 'saved' | 'dirty' | 'saving' | 'error';

export function useSiteDraft(weddingId: string, initial: SiteEditorDto) {
  const path = `/weddings/${weddingId}/site`;
  const server = useRef(initial);
  const pending = useRef<Patch>({});
  const running = useRef<Promise<void> | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const [snapshot, setSnapshot] = useState({ server: initial, pending: {} as Patch });
  const [status, setStatus] = useState<SaveStatus>('saved');
  const [error, setError] = useState<unknown>(null);
  /** Set after a partner's change had to be merged in. */
  const [merged, setMerged] = useState(false);

  const publishState = useCallback(() => {
    setSnapshot({ server: server.current, pending: pending.current });
  }, []);

  const send = useCallback(
    (version: number, patch: Patch) =>
      api<SiteEditorDto>(path, { method: 'PATCH', body: { version, ...patch } }),
    [path],
  );

  const flush = useCallback(async (): Promise<void> => {
    clearTimeout(timer.current);
    while (running.current) await running.current;
    const taken = pending.current;
    if (Object.keys(taken).length === 0) return;
    const run = (async () => {
      setStatus('saving');
      const base = server.current;
      try {
        let next: SiteEditorDto;
        try {
          next = await send(base.version, taken);
        } catch (failure) {
          if (!(failure instanceof ApiError) || failure.code !== 'stale_version') throw failure;
          const theirs = await api<SiteEditorDto>(path);
          next = await send(theirs.version, rebase(base, theirs, taken));
          setMerged(true);
        }
        server.current = next;
        // What was typed while the request ran stays pending.
        pending.current = Object.fromEntries(
          Object.entries(pending.current).filter(
            ([key, value]) => value !== taken[key as keyof Patch],
          ),
        );
        setError(null);
        setStatus(Object.keys(pending.current).length ? 'dirty' : 'saved');
        publishState();
      } catch (failure) {
        setError(failure);
        setStatus('error');
        throw failure;
      }
    })();
    running.current = run.catch(() => undefined).then(() => void (running.current = null));
    await run;
  }, [path, publishState, send]);

  const change = useCallback(
    (patch: Patch) => {
      const slots =
        patch.slots && pending.current.slots ? { ...pending.current.slots, ...patch.slots } : null;
      pending.current = { ...pending.current, ...patch, ...(slots ? { slots } : null) };
      setStatus('dirty');
      publishState();
      clearTimeout(timer.current);
      timer.current = setTimeout(() => void flush().catch(() => undefined), DELAY);
    },
    [flush, publishState],
  );

  // Edits typed while a save was running are sent once it is done.
  useEffect(() => {
    if (status !== 'dirty') return;
    const again = setTimeout(() => void flush().catch(() => undefined), DELAY * 2);
    return () => clearTimeout(again);
  }, [status, snapshot, flush]);

  /** For requests that change the site themselves (uploads, publishing). */
  const run = useCallback(
    async (request: () => Promise<SiteEditorDto>) => {
      await flush();
      server.current = await request();
      publishState();
    },
    [flush, publishState],
  );

  useUnsavedChanges(status !== 'saved');

  const view = useMemo(() => applyPatch(snapshot.server, snapshot.pending), [snapshot]);
  return { view, status, error, merged, change, flush, run };
}

export type SiteDraft = ReturnType<typeof useSiteDraft>;
