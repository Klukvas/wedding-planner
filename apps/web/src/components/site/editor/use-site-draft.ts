'use client';

import type { SiteEditorDto } from '@wp/core/contracts/site';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { api } from '@/lib/api/client';
import { ApiError } from '@/lib/api/error';
import { createDraft } from './draft-engine';
import type { Patch } from './merge';

export type { SaveStatus } from './draft-engine';

/** Long enough not to save on every letter, short enough that closing the tab rarely matters. */
const DELAY = 700;

export function useSiteDraft(weddingId: string, initial: SiteEditorDto) {
  const [engine] = useState(() => {
    const path = `/weddings/${weddingId}/site`;
    return createDraft(initial, {
      send: (version, patch) =>
        api<SiteEditorDto>(path, { method: 'PATCH', body: { version, ...patch } }),
      load: () => api<SiteEditorDto>(path),
      // "not_found": the edit names a picture that has been removed since.
      isOutdated: (error) =>
        error instanceof ApiError && ['stale_version', 'not_found'].includes(error.code),
    });
  });
  const state = useSyncExternalStore(engine.subscribe, engine.snapshot, engine.snapshot);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const flush = useCallback(() => {
    clearTimeout(timer.current);
    return engine.flush();
  }, [engine]);

  const change = useCallback(
    (patch: Patch) => {
      engine.change(patch);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => void flush().catch(() => undefined), DELAY);
    },
    [engine, flush],
  );

  // Edits typed while a save was running are sent once it is done.
  useEffect(() => {
    if (state.status !== 'dirty') return;
    const again = setTimeout(() => void flush().catch(() => undefined), DELAY * 2);
    return () => clearTimeout(again);
  }, [state, flush]);

  useEffect(() => {
    const retry = () => void flush().catch(() => undefined);
    window.addEventListener('online', retry);
    return () => window.removeEventListener('online', retry);
  }, [flush]);

  return { ...state, change, flush, run: engine.run };
}

export type SiteDraft = ReturnType<typeof useSiteDraft>;
