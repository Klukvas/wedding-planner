'use client';

import type { Locale } from '@wp/config/locales';
import type { FinderMatchDto, FinderResultDto } from '@wp/core/contracts/finder';
import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { InlineError } from '@/components/ui/inline-error';
import { Input } from '@/components/ui/input';
import { useHydrated } from '@/components/ui/use-media-query';
import { api } from '@/lib/api/client';
import { useErrorText } from '@/lib/query/use-error-text';
import { Hall } from './hall';

const fullName = ({ firstName, lastInitial }: FinderMatchDto) =>
  lastInitial ? `${firstName} ${lastInitial}.` : firstName;

function Seats({
  match,
  events,
  locale,
}: {
  match: FinderMatchDto;
  events: FinderResultDto['events'];
  locale: Locale;
}) {
  const t = useTranslations('finder');
  const kinds = useTranslations('events.kind');
  if (match.seats.length === 0) return <p className="text-body-touch">{t('noTable')}</p>;
  return (
    <ul className="grid grid-cols-1 gap-8">
      {match.seats.map((seat) => {
        const event = events.find((e) => e.id === seat.eventId);
        const table = seat.tableLabel ? t('table', { label: seat.tableLabel }) : t('tableUnnamed');
        return (
          <li key={seat.eventId} className="grid grid-cols-1 gap-3">
            {event ? (
              <p className="text-small text-text-muted">
                {event.title?.[locale] || kinds(event.kind as Parameters<typeof kinds>[0])}
              </p>
            ) : null}
            <p className="font-display text-display-l break-words lining-nums">{table}</p>
            {event ? (
              <Hall
                plan={event.plan}
                tableId={seat.tableId}
                label={t('planLabel', { label: seat.tableLabel ?? '—' })}
              />
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

export function FinderSearch({
  slug,
  locale,
  minLetters,
  maxMatches,
}: {
  slug: string;
  locale: Locale;
  minLetters: number;
  maxMatches: number;
}) {
  const t = useTranslations('finder');
  const errorText = useErrorText();
  const hydrated = useHydrated();
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<FinderResultDto | null>(null);
  const [chosen, setChosen] = useState<number | null>(null);
  const [tooShort, setTooShort] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);

  const search = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    const query = input.current?.value ?? '';
    const short = (query.match(/\p{L}/gu)?.length ?? 0) < minLetters;
    setTooShort(short);
    setFailure(null);
    if (short) {
      input.current?.focus();
      return;
    }
    setBusy(true);
    try {
      const found = await api<FinderResultDto>(`/public/finder/${slug}/search`, {
        method: 'POST',
        body: { q: query.trim() },
      });
      setResult(found);
      setChosen(found.matches.length === 1 ? 0 : null);
      // The keyboard would otherwise cover the answer.
      if (found.matches.length > 0) input.current?.blur();
    } catch (error) {
      setResult(null);
      setFailure(errorText(error));
    } finally {
      setBusy(false);
    }
  };

  const match = result && chosen !== null ? result.matches[chosen] : undefined;
  const answer = useRef<HTMLDivElement>(null);
  // On a phone the table would otherwise appear below the fold.
  useEffect(() => {
    answer.current?.scrollIntoView({ block: 'nearest' });
  }, [match]);

  return (
    <div className="grid grid-cols-1 gap-6">
      <form
        noValidate
        onSubmit={(e) => void search(e)}
        method="post"
        className="grid grid-cols-1 gap-3"
      >
        <Field
          label={t('query')}
          hint={t('queryHint', { count: minLetters })}
          error={tooShort ? t('tooShort', { count: minLetters }) : undefined}
        >
          <Input
            ref={input}
            // Not controlled: a name typed before the page is ready stays.
            maxLength={60}
            autoComplete="off"
            autoCapitalize="words"
            spellCheck={false}
            enterKeyHint="search"
            className="h-13 text-body-touch"
            onChange={() => setTooShort(false)}
          />
        </Field>
        <Button
          type="submit"
          variant="primary"
          size="guest"
          block
          loading={busy}
          disabled={!hydrated}
        >
          {t('search')}
        </Button>
      </form>

      {failure ? <InlineError>{failure}</InlineError> : null}

      <div aria-live="polite" className="grid grid-cols-1 gap-6">
        {busy ? <p className="sr-only">{t('searching')}</p> : null}
        {result && result.matches.length === 0 ? (
          <div>
            <h2 className="font-display text-display-s">{t('noMatchTitle')}</h2>
            <p className="mt-1 text-body-touch text-text-secondary">{t('noMatchBody')}</p>
          </div>
        ) : null}
        {result && result.matches.length > 1 ? (
          <div className="grid grid-cols-1 gap-2">
            <h2 className="text-body-touch font-medium">{t('several')}</h2>
            {result.matches.map((candidate, i) => {
              const tables = [...new Set(candidate.seats.map((s) => s.tableLabel).filter(Boolean))];
              return (
                <button
                  key={i}
                  type="button"
                  aria-pressed={chosen === i}
                  onClick={() => setChosen(i)}
                  className="flex min-h-13 cursor-pointer items-center justify-between gap-4 rounded-m border border-line-strong bg-surface px-4 py-2 text-left text-body-touch aria-pressed:border-accent aria-pressed:bg-accent-soft aria-pressed:shadow-[inset_0_0_0_1px_var(--color-accent)]"
                >
                  <span className="min-w-0 font-medium break-words">{fullName(candidate)}</span>
                  {tables.length ? (
                    <span className="shrink-0 text-text-muted">
                      {t('table', { label: tables.join(', ') })}
                    </span>
                  ) : null}
                </button>
              );
            })}
            {result.matches.length >= maxMatches ? (
              <p className="text-small text-text-muted">{t('maxMatches')}</p>
            ) : null}
          </div>
        ) : null}
        {result && match ? (
          <div ref={answer} className="grid scroll-m-4 grid-cols-1 gap-2">
            <h2 className="text-body-touch text-text-secondary">{fullName(match)}</h2>
            <Seats match={match} events={result.events} locale={locale} />
          </div>
        ) : null}
      </div>
    </div>
  );
}
