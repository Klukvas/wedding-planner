'use client';

import { useMutation } from '@tanstack/react-query';
import type { Locale } from '@wp/config/locales';
import type { EventDto } from '@wp/core/contracts/events';
import type { HouseholdDto } from '@wp/core/contracts/guests';
import type { SetResponsesInput } from '@wp/core/contracts/rsvp';
import { useLocale, useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';
import { localized } from '@/components/events/event-text';
import { Button } from '@/components/ui/button';
import { InlineError } from '@/components/ui/inline-error';
import { Segmented } from '@/components/ui/segmented';
import { Select } from '@/components/ui/select';
import { useToast } from '@/components/ui/toast';
import { api } from '@/lib/api/client';
import { useErrorText } from '@/lib/query/use-error-text';
import { guestName } from './model';
import { useRefreshGuests, useStoreHousehold, weddingPath } from './queries';
import { useEventLabel } from './toolbar';

type Status = 'pending' | 'attending' | 'declined';
interface Answer {
  status: Status;
  dish: string;
}
const NO_DISH = 'none';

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
  const invited = events.filter((e) => household.eventIds.includes(e.id));

  const [initial] = useState(() => {
    const map: Record<string, Answer> = {};
    for (const guest of household.guests) {
      for (const event of invited) {
        const response = guest.responses.find((r) => r.eventId === event.id);
        map[`${guest.id}/${event.id}`] = {
          status: response?.status ?? 'pending',
          dish: response?.menuOptionId ?? NO_DISH,
        };
      }
    }
    return map;
  });
  const [answers, setAnswers] = useState(initial);

  const change = (next: Record<string, Answer>) => {
    setAnswers(next);
    onDirty(JSON.stringify(next) !== JSON.stringify(initial));
  };
  const set = (key: string, patch: Partial<Answer>) =>
    change({ ...answers, [key]: { ...answers[key]!, ...patch } });

  const changed = household.guests.flatMap((guest) => {
    const responses = invited.flatMap((event) => {
      const key = `${guest.id}/${event.id}`;
      const answer = answers[key]!;
      const before = initial[key]!;
      if (answer.status === before.status && answer.dish === before.dish) return [];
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

  const save = useMutation({
    meta: { silent: true },
    mutationFn: () =>
      api<HouseholdDto>(`${weddingPath(weddingId)}/households/${household.id}/responses`, {
        method: 'PUT',
        body: {
          householdVersion: household.version,
          guests: changed,
        } satisfies SetResponsesInput & {
          householdVersion: number;
        },
      }),
    onSuccess: (next) => {
      store(next);
      onDirty(false);
      toast({ message: common('saved') });
      onDone();
    },
    onError: () => void refresh(),
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (changed.length > 0) save.mutate();
    else onDone();
  };

  return (
    <form id="answers-form" onSubmit={submit} method="post" className="grid gap-5">
      {save.error ? <InlineError>{errorText(save.error)}</InlineError> : null}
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
      {household.guests.map((guest) => (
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
