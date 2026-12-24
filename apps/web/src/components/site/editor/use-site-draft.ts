'use client';

import type { SiteEditorDto } from '@wp/core/contracts/site';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { api } from '@/lib/api/client';
import { ApiError } from '@/lib/api/error';
import { useUnsavedChanges } from '@/lib/unsaved';
import { createDraft } from './draft-engine';
import type { DraftState, Patch } from './merge';

export type { SaveStatus } from './draft-engine';

/** Long enough not to save on every letter, short enough that closing the tab rarely matters. */
const DELAY = 700;
/** The longest wait between two attempts while saving keeps failing. */
const RETRY_LIMIT = 30_000;
/** Browsers let a request outlive its page only up to 64 KB. */
const KEEPALIVE_BYTES = 60_000;

const is = (error: unknown, ...codes: string[]) =>
  error instanceof ApiError && codes.includes(error.code);

export function useSiteDraft(weddingId: string, initial: SiteEditorDto) {
  const [engine] = useState(() => {
    const path = `/weddings/${weddingId}/site`;
    return createDraft(initial, {
      send: (version, patch) => {
        const body = { version, ...patch };
        const keepalive = new TextEncoder().encode(JSON.stringify(body)).length < KEEPALIVE_BYTES;
        return api<SiteEditorDto>(path, { method: 'PATCH', body, keepalive });
      },
      load: () => api<SiteEditorDto>(path),
      // "not_found": the edit names a picture that has been removed since.
      isOutdated: (error) => is(error, 'stale_version', 'not_found'),
      isRefused: (error) => is(error, 'validation_failed', 'limit_reached', 'plan_limit_reached'),
    });
  });
  const state = useSyncExternalStore(engine.subscribe, engine.snapshot, engine.snapshot);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const flush = useCallback(() => {
    clearTimeout(timer.current);
    return engine.flush();
  }, [engine]);
  const save = useCallback(() => void flush().catch(() => undefined), [flush]);

  /** `seen` is what the edit was made on; by default what is on screen now. */
  const change = useCallback(
    (patch: Patch, seen: DraftState = state.state) => {
      engine.change(patch, seen);
      clearTimeout(timer.current);
      timer.current = setTimeout(save, DELAY);
    },
    [engine, save, state.state],
  );

  // Edits typed while a save was running are sent once it is done.
  useEffect(() => {
    if (state.status !== 'dirty') return;
    const again = setTimeout(save, DELAY * 2);
    return () => clearTimeout(again);
  }, [state, save]);

  useEffect(() => {
    if (!state.failures) return;
    const later = setTimeout(save, Math.min(1000 * 2 ** state.failures, RETRY_LIMIT));
    return () => clearTimeout(later);
  }, [state.failures, save]);

  useEffect(() => {
    // Out of sight may be the last thing that happens to a page, on a phone especially.
    const seen = () => {
      if (document.visibilityState === 'hidden') save();
      else void engine.refresh().catch(() => undefined);
    };
    window.addEventListener('online', save);
    window.addEventListener('pagehide', save);
    document.addEventListener('visibilitychange', seen);
    return () => {
      window.removeEventListener('online', save);
      window.removeEventListener('pagehide', save);
      document.removeEventListener('visibilitychange', seen);
    };
  }, [engine, save]);

  useUnsavedChanges(state.status !== 'saved');

  const retry = useCallback(() => engine.retry(), [engine]);

  return { ...state, change, flush, retry, dismiss: engine.dismiss, run: engine.run };
}

export type SiteDraft = ReturnType<typeof useSiteDraft>;
