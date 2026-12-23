'use client';

import { useCallback, useEffect, useRef } from 'react';

/**
 * A copy of what is being typed. An ended session reloads the page to sign in again, and the
 * form has to be there afterwards. Dietary notes are never put here.
 *
 * The cabinet keeps it for the tab. A guest comes back by opening the link again, usually in a
 * new tab, so their copy outlives the tab, for a day.
 */
const PREFIX = 'wp-draft:';
const DAY_MS = 86_400_000;

export type DraftScope = 'tab' | 'device';

const storage = (scope: DraftScope) =>
  scope === 'tab' ? window.sessionStorage : window.localStorage;

export function readDraft<T>(key: string, scope: DraftScope = 'tab'): T | null {
  try {
    const stored = storage(scope).getItem(PREFIX + key);
    if (!stored) return null;
    const { at, value } = JSON.parse(stored) as { at: number; value: T };
    return Date.now() - at < DAY_MS ? value : null;
  } catch {
    // No window, no storage or a damaged entry: there is simply no draft.
    return null;
  }
}

export function removeDraft(key: string, scope: DraftScope = 'tab'): void {
  try {
    storage(scope).removeItem(PREFIX + key);
  } catch {
    // Nothing was stored.
  }
}

/** Writes the draft while there is something unsaved. Returns how to forget it. */
export function useDraft(
  key: string,
  value: unknown,
  dirty: boolean,
  scope: DraftScope = 'tab',
): () => void {
  const wasDirty = useRef(false);
  useEffect(() => {
    if (dirty) {
      try {
        storage(scope).setItem(PREFIX + key, JSON.stringify({ at: Date.now(), value }));
      } catch {
        // Private mode without storage.
      }
    } else if (wasDirty.current) removeDraft(key, scope);
    wasDirty.current = dirty;
  }, [key, value, dirty, scope]);
  return useCallback(() => {
    wasDirty.current = false;
    removeDraft(key, scope);
  }, [key, scope]);
}
