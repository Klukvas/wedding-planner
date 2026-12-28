'use client';

import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { SearchInput } from '@/components/ui/input';
import { Notice } from '@/components/ui/inline-error';
import { dayPlanReader } from '@/lib/query/day-plan';
import { type Candidate, matchesSource } from './contact-model';
import { contactsPath } from './contact-queries';
import { LoadingRows, QueryError } from './query-state';

export function ContactSourcePicker({
  weddingId,
  source,
  selected,
  onPick,
}: {
  weddingId: string;
  source: 'guest' | 'vendor';
  selected: Candidate | null;
  onPick: (candidate: Candidate | null) => void;
}) {
  const t = useTranslations('timeline.contacts');
  const [search, setSearch] = useState('');
  const searchField = useRef<HTMLInputElement>(null);
  const changeButton = useRef<HTMLButtonElement>(null);
  const choose = (person: Candidate | null) => {
    setSearch('');
    onPick(person);
    // Selection replaces the focused control with the preview, and vice versa.
    requestAnimationFrame(() => (person ? changeButton : searchField).current?.focus());
  };
  const query = useQuery({
    queryKey: ['day-contacts', weddingId, source],
    queryFn: dayPlanReader<Candidate[]>(`${contactsPath(weddingId)}/sources/${source}s`),
    gcTime: 0,
    staleTime: 0,
    enabled: !selected,
  });
  const matches = selected
    ? undefined
    : query.data?.filter((person) => matchesSource(person, search));
  return (
    <div className="grid min-w-0 grid-cols-1 gap-2">
      {source === 'guest' ? <p className="text-small text-text-muted">{t('household')}</p> : null}
      {selected ? (
        <Notice
          action={
            <Button ref={changeButton} variant="quiet" size="sm" onClick={() => choose(null)}>
              {t('change')}
            </Button>
          }
        >
          <strong className="font-medium">{selected.name}</strong>
          <br />
          {selected.phoneE164 ?? t(source === 'vendor' ? 'unusable' : 'noPhone')}
        </Notice>
      ) : (
        <>
          <SearchInput
            ref={searchField}
            aria-label={t('search')}
            placeholder={t('search')}
            autoComplete="off"
            value={search}
            onValueChange={setSearch}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.preventDefault();
            }}
          />
          {query.isError ? <QueryError query={query} /> : null}
          {query.isPending ? <LoadingRows /> : null}
          {matches?.length ? (
            <ul className="max-h-52 divide-y divide-line overflow-y-auto border-y border-line">
              {matches.map((person) => (
                <li key={person.id}>
                  <button
                    type="button"
                    className="grid min-h-11 w-full grid-cols-1 gap-1 px-2 py-2 text-left wrap-anywhere hover:bg-surface-sunken focus-visible:-outline-offset-2"
                    onClick={() => choose(person)}
                  >
                    <span>
                      {person.name}
                      {'company' in person && person.company ? ` · ${person.company}` : ''}
                    </span>
                    <span className="text-small text-text-muted tabular-nums">
                      {person.phoneE164 ?? t(source === 'vendor' ? 'unusable' : 'noPhone')}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          ) : matches ? (
            <p role="status" className="text-small text-text-muted">
              {t(search.trim() ? 'noMatch' : 'noSources')}
            </p>
          ) : null}
        </>
      )}
    </div>
  );
}
