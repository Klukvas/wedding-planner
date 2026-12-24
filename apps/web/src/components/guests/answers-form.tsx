'use client';

import { useMutation } from '@tanstack/react-query';
import type { Locale } from '@wp/config/locales';
import type { EventDto } from '@wp/core/contracts/events';
import type { HouseholdDto } from '@wp/core/contracts/guests';
import type { SetResponsesInput } from '@wp/core/contracts/rsvp';
import { useLocale, useTranslations } from 'next-intl';
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { localized } from '@/components/events/event-text';
import { Button } from '@/components/ui/button';
import { InlineError } from '@/components/ui/inline-error';
import { Segmented } from '@/components/ui/segmented';
import { Select } from '@/components/ui/select';
import { useToast } from '@/components/ui/toast';
import { api } from '@/lib/api/client';
import { ApiError } from '@/lib/api/error';
import { readDraft, useDraft } from '@/lib/query/draft';
import { useErrorText } from '@/lib/query/use-error-text';
import { remoteChanges, same, type RemoteChange } from './draft';
import { guestName } from './model';
import { useRefreshGuests, useStoreHousehold, weddingPath } from './queries';
import { RemoteNotice } from './remote-notice';
import { useEventLabel } from './toolbar';

type Status = 'pending' | 'attending' | 'declined';
interface Answer {
  status: Status;
  dish: string;
}
const NO_DISH = 'none';
interface Saved {
  base: HouseholdDto;
  answers: Record<string, Answer>;
}

function answersOf(household: HouseholdDto, events: readonly EventDto[]): Record<string, Answer> {
  const map: Record<string, Answer> = {};
  for (const guest of household.guests) {
    for (const event of events.filter((e) => household.eventIds.includes(e.id))) {
      const response = guest.responses.find((r) => r.eventId === event.id);
      map[`${guest.id}/${event.id}`] = {
        status: response?.status ?? 'pending',
        dish: response?.menuOptionId ?? NO_DISH,
      };
    }
  }
  return map;
}

/** Replies the couple heard by phone or in person, entered for the household. */
export function AnswersForm({
  weddingId,
  household,
  events,
  onDirty,
  onDone,
}: {
  weddingId: string;
  household: HouseholdDto;
  events: readonly EventDto[];
  onDirty: (dirty: boolean) => void;
  onDone: () => void;
}) {
  const t = useTranslations('guests');
  const common = useTranslations('common');
  const locale = useLocale() as Locale;
  const label = useEventLabel();
  const toast = useToast();
  const store = useStoreHousehold(weddingId);
  const refresh = useRefreshGuests(weddingId);
  const errorText = useErrorText();
  const draftKey = `answers:${weddingId}:${household.id}`;
  const [restored] = useState(() => readDraft<Saved>(draftKey));
  // The household the answers were read from; its version travels with the save.
  const [base, setBase] = useState<HouseholdDto>(restored?.base ?? household);
  const invited = events.filter((e) => base.eventIds.includes(e.id));
  const initial = useMemo(() => answersOf(base, events), [base, events]);
  const [answers, setAnswers] = useState(() => ({ ...initial, ...restored?.answers }));
  const [remote, setRemote] = useState<RemoteChange[] | null>(null);
  const notice = useRef<HTMLDivElement>(null);
  const dirty = !same(answers, initial);
  const copy = useMemo(() => ({ base, answers }), [base, answers]);
  const forget = useDraft(draftKey, copy, dirty);
  useEffect(() => onDirty(dirty), [dirty, onDirty]);

  const change = setAnswers;
  const set = (key: string, patch: Partial<Answer>) =>
    change({ ...answers, [key]: { ...answers[key]!, ...patch } });

  const changed = base.guests.flatMap((guest) => {
    const responses = invited.flatMap((event) => {
      const key = `${guest.id}/${event.id}`;
      const answer = answers[key]!;
      const before = initial[key]!;
      if (same(answer, before)) return [];
      return [
        {
          eventId: event.id,
          status: answer.status,
          menuOptionId:
            answer.status !== 'attending' || answer.dish === NO_DISH ? null : answer.dish,
        },
      ];
    });
    return responses.length > 0 ? [{ guestId: guest.id, responses }] : [];
  });

  /** The family answered meanwhile: untouched answers take theirs, the rest stay as entered. */
  const catchUp = async (error: ApiError) => {
    const theirs =
      (error.details as { household?: HouseholdDto } | undefined)?.household ??
      (await api<HouseholdDto>(`${weddingPath(weddingId)}/households/${base.id}`));
    const next = answersOf(theirs, events);
    setRemote(remoteChanges(base, theirs));
    setAnswers((mine) =>
      Object.fromEntries(
        Object.entries(next).map(([key, value]) => [
          key,
          initial[key] && mine[key] && !same(mine[key], initial[key]) ? mine[key] : value,
        ]),
      ),
    );
    setBase(theirs);
    requestAnimationFrame(() => notice.current?.focus());
  };

  const save = useMutation({
    meta: { silent: true },
    mutationFn: () =>
      api<HouseholdDto>(`${weddingPath(weddingId)}/households/${base.id}/responses`, {
        method: 'PUT',
        body: { householdVersion: base.version, guests: changed } satisfies SetResponsesInput,
      }),
    onMutate: () => setRemote(null),
    onSuccess: (next) => {
      store(next);
      forget();
      onDirty(false);
      toast({ message: common('saved') });
      onDone();
    },
    onError: async (error) => {
      void refresh();
      if (error instanceof ApiError && error.code === 'stale_version') {
        await catchUp(error).catch(() => undefined);
      }
    },
  });
  const failed =
    save.error && !(save.error instanceof ApiError && save.error.code === 'stale_version');

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (save.isPending) return;
    if (changed.length > 0) save.mutate();
    else {
      forget();
      onDone();
    }
  };

  return (
    <form id="answers-form" onSubmit={submit} method="post" className="grid gap-5">
      {remote ? <RemoteNotice changes={remote} events={events} ref={notice} /> : null}
      {failed ? <InlineError>{errorText(save.error)}</InlineError> : null}
      <Button
        className="justify-self-start"
        size="sm"
        onClick={() =>
          change(
            Object.fromEntries(
              Object.entries(answers).map(([key, a]) => [key, { ...a, status: 'attending' }]),
            ),
          )
        }
      >
        {t('answers.everyone')}
      </Button>
      {base.guests.map((guest) => (
        <fieldset key={guest.id} className="min-w-0 border-t border-line pt-3">
          <legend className="float-left mb-1 w-full font-medium">{guestName(guest)}</legend>
          <div className="clear-both grid gap-3">
            {invited.map((event) => {
              const key = `${guest.id}/${event.id}`;
              const answer = answers[key]!;
              const dishes = event.menu.filter((o) => !o.isChildMenu || guest.ageGroup !== 'adult');
              return (
                <div key={event.id} className="grid gap-1.5">
                  <span className="text-small text-text-secondary">{label(event)}</span>
                  <Segmented<Status>
                    label={`${guestName(guest)}, ${label(event)}`}
                    value={answer.status}
                    onValueChange={(status) => set(key, { status })}
                    block
                    options={[
                      { value: 'attending', label: common('response.yes') },
                      { value: 'declined', label: common('response.no') },
                      { value: 'pending', label: common('response.waiting') },
                    ]}
                  />
                  {answer.status === 'attending' && dishes.length > 0 ? (
                    <Select
                      aria-label={`${t('columns.dish')}: ${guestName(guest)}`}
                      value={answer.dish}
                      onValueChange={(dish) => set(key, { dish })}
                      options={[
                        { value: NO_DISH, label: t('answers.noDish') },
                        ...dishes.map((o) => ({ value: o.id, label: localized(o.label, locale) })),
                      ]}
                    />
                  ) : null}
                </div>
              );
            })}
          </div>
        </fieldset>
      ))}
    </form>
  );
}
