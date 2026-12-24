'use client';

import type { Locale } from '@wp/config/locales';
import { ChevronDown, CopyCheck, Users } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useId } from 'react';
import type { GuestEvent } from '../invitation/event-details';
import { localized } from '../invitation/text';
import { cx } from '../ui/cx';
import { controlClass, controlHeight } from '../ui/field';
import { Segmented } from '../ui/segmented';
import type { Answer, Person, Status } from './form-state';

export function NativeSelect({
  label,
  value,
  onChange,
  children,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  children: React.ReactNode;
}) {
  return (
    <span className="relative block min-w-0 flex-1">
      <select
        aria-label={label}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className={cx(controlClass, controlHeight, '!text-input appearance-none truncate pr-9')}
      >
        {children}
      </select>
      <ChevronDown
        size={16}
        aria-hidden="true"
        className="pointer-events-none absolute inset-y-0 right-3 my-auto text-text-secondary"
      />
    </span>
  );
}

const quiet =
  'inline-flex min-h-11 items-center gap-2 rounded-m text-body-touch text-text-secondary underline decoration-line-strong underline-offset-4';

export function EventBlock({
  event,
  title,
  people,
  personName,
  locale,
  fallback,
  copyLabel,
  onAnswer,
  onAllAttend,
  onCopy,
}: {
  event: GuestEvent;
  title: string;
  people: readonly Person[];
  personName: (person: Person) => string;
  locale: Locale;
  fallback: Locale;
  /** Present when answers can be copied from the first event. */
  copyLabel: string | null;
  onAnswer: (personKey: string, answer: Partial<Answer>) => void;
  onAllAttend: () => void;
  onCopy: () => void;
}) {
  const t = useTranslations('rsvp');
  const heading = useId();
  return (
    <section aria-labelledby={heading} className="border-y border-line bg-surface px-5 py-5">
      <h2 id={heading} className="font-display text-display-m">
        {title}
      </h2>
      <p className="text-small text-text-muted tabular-nums">
        {[event.startTime, event.venueName].filter(Boolean).join(', ')}
      </p>
      <div className="flex flex-wrap gap-x-6">
        {people.length > 1 ? (
          <button type="button" className={quiet} onClick={onAllAttend}>
            <Users size={16} aria-hidden="true" />
            {t('allAttend')}
          </button>
        ) : null}
        {copyLabel ? (
          <button type="button" className={quiet} onClick={onCopy}>
            <CopyCheck size={16} aria-hidden="true" />
            {copyLabel}
          </button>
        ) : null}
      </div>
      <ul className="mt-1">
        {people.map((person) => {
          const answer = person.answers[event.id] ?? { status: null, dish: '' };
          const name = personName(person);
          // Children's dishes are offered only to children, and listed first for them.
          const child = person.ageGroup !== 'adult';
          const menu = event.menu
            .filter((dish) => child || !dish.isChildMenu)
            .sort((a, b) => Number(child && b.isChildMenu) - Number(child && a.isChildMenu));
          return (
            <li key={person.key} className="border-t border-line py-3">
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0 wrap-anywhere">
                  <p className="text-body-touch font-medium">{name}</p>
                  {child ? (
                    <p className="text-caption text-text-muted">{t(`ages.${person.ageGroup}`)}</p>
                  ) : null}
                </div>
                <Segmented<Status>
                  appearance="answer"
                  label={t('answerFor', { name, event: title })}
                  value={answer.status}
                  onValueChange={(status) => onAnswer(person.key, { status })}
                  options={[
                    { value: 'attending', label: t('yes') },
                    { value: 'declined', label: t('no') },
                  ]}
                  className="shrink-0"
                />
              </div>
              {answer.status === 'attending' && menu.length > 0 ? (
                <div className="mt-2 flex items-center gap-3">
                  <span aria-hidden="true" className="text-small text-text-muted">
                    {t('dish')}
                  </span>
                  <NativeSelect
                    label={t('dishFor', { name })}
                    value={menu.some((dish) => dish.id === answer.dish) ? answer.dish : ''}
                    onChange={(dish) => onAnswer(person.key, { dish })}
                  >
                    <option value="">{t('dishEmpty')}</option>
                    {menu.map((dish) => {
                      const label = localized(dish.label, locale, fallback) ?? '';
                      return (
                        <option key={dish.id} value={dish.id}>
                          {dish.isChildMenu ? t('childMenu', { dish: label }) : label}
                        </option>
                      );
                    })}
                  </NativeSelect>
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
