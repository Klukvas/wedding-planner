'use client';

import { useQuery } from '@tanstack/react-query';
import type { FeedDto } from '@wp/core/contracts/rsvp';
import { useEffect, useRef } from 'react';
import { api } from '../api/client';
import { ApiError } from '../api/error';

/** The pace PLAN.md sets for following other people's changes on a visible page. */
export const LIVE_INTERVAL_MS = 3000;

/** The newest change the feed knows of; 0 for an empty one. */
export const feedHead = (feed: Pick<FeedDto, 'entries'> | undefined): number | undefined =>
  feed && (feed.entries[0]?.seq ?? 0);

/** Holders that must not be sent away to sign in: their edits live only in this page. */
let signInHolds = 0;

/**
 * Keeps the page where it is when the session ends, until the returned function runs. Only the
 * floor plan uses it: it keeps its edits and offers sign-in in a new tab. Forms elsewhere rely
 * on the reload to sign in and get their drafts back.
 */
export function holdSignIn(): () => void {
  signInHolds += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    signInHolds -= 1;
  };
}

type Here = Pick<Location, 'pathname' | 'search' | 'assign'>;

/**
 * The session ended while the page was open: sign in again and come back. True when the error
 * was that, so that nobody shows it as a failure.
 */
export function signInAgain(error: unknown, here: Here = window.location): boolean {
  if (!(error instanceof ApiError) || error.code !== 'unauthenticated') return false;
  if (signInHolds > 0) return true;
  const next = encodeURIComponent(here.pathname + here.search);
  here.assign(`/login?next=${next}`);
  return true;
}

/** A refusal will not turn into an answer by asking again; a lost connection may. */
export const keepAsking = (error: unknown) =>
  !(error instanceof ApiError && error.status >= 400 && error.status < 500);

/**
 * Calls `onChange` when a reply has arrived since the last look, and once on return to the tab.
 * The query library pauses the interval while the tab is hidden.
 */
export function useLiveFeed(weddingId: string, onChange: () => void, enabled = true): void {
  const callback = useRef(onChange);
  useEffect(() => {
    callback.current = onChange;
  });
  const seen = useRef<number | undefined>(undefined);
  const { data, refetch } = useQuery({
    queryKey: ['feed-head', weddingId],
    queryFn: ({ signal }) => api<FeedDto>(`/weddings/${weddingId}/feed?limit=5`, { signal }),
    enabled,
    staleTime: 0,
    retry: false,
    refetchOnMount: 'always',
    refetchOnWindowFocus: false,
    refetchInterval: (query) => (keepAsking(query.state.error) ? LIVE_INTERVAL_MS : false),
  });
  const head = feedHead(data);

  useEffect(() => {
    if (head === undefined) return;
    const before = seen.current;
    seen.current = head;
    if (before !== undefined && before !== head) callback.current();
  }, [head]);

  useEffect(() => {
    if (!enabled) return;
    const back = () => {
      if (document.visibilityState !== 'visible') return;
      // Not every change is a reply (a letter opened, a partner's edit), so read again anyway.
      void refetch().then((result) => {
        seen.current = feedHead(result.data) ?? seen.current;
        callback.current();
      });
    };
    document.addEventListener('visibilitychange', back);
    return () => document.removeEventListener('visibilitychange', back);
  }, [enabled, refetch]);
}
