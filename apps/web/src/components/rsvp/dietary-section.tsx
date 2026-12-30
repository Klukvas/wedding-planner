'use client';

import { Plus } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useEffect, useId, useRef, useState } from 'react';
import { Button } from '../ui/button';
import { Checkbox } from '../ui/checkbox';
import { cx } from '../ui/cx';
import { controlClass, controlHeight } from '../ui/field';
import type { Person } from './form-state';

/** A saved note: never shown again, only replaced or withdrawn (at any time). */
export function StoredNote({
  name,
  busy,
  onWithdraw,
}: {
  name: string;
  busy: boolean;
  onWithdraw: () => void;
}) {
  const t = useTranslations('rsvp');
  const questionId = useId();
  const [asking, setAsking] = useState(false);
  // Each of the two buttons replaces the other, so focus is handed over.
  const answered = useRef(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const question = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (asking) question.current?.focus();
    else if (answered.current) trigger.current?.focus();
    answered.current = asking;
  }, [asking]);
  return (
    <div className="grid justify-items-start gap-2 text-small text-text-secondary">
      <p>{t('dietary.stored')}</p>
      {asking ? (
        <div
          ref={question}
          tabIndex={-1}
          role="group"
          aria-label={t('dietary.withdrawFor', { name })}
          aria-describedby={questionId}
          className="grid gap-2 rounded-m"
        >
          <p id={questionId}>{t('dietary.question')}</p>
          <div className="flex flex-wrap gap-2">
            <Button variant="destructive" loading={busy} onClick={onWithdraw}>
              {t('dietary.confirm')}
            </Button>
            <Button variant="quiet" onClick={() => setAsking(false)}>
              {t('dietary.keep')}
            </Button>
          </div>
        </div>
      ) : (
        <button
          ref={trigger}
          type="button"
          aria-label={t('dietary.withdrawFor', { name })}
          onClick={() => setAsking(true)}
          className="min-h-11 rounded-m text-left underline decoration-line-strong underline-offset-4"
        >
          {t('dietary.withdraw')}
        </button>
      )}
    </div>
  );
}

export function DietarySection({
  people,
  personName,
  note,
  consent,
  busy,
  onText,
  onConsent,
  onWithdraw,
}: {
  people: readonly Person[];
  personName: (person: Person) => string;
  /** Who sees the note: the text the consent is given to. */
  note: 'noteStudio' | 'noteIndependent';
  /** Ticked for the text on the screen now. */
  consent: boolean;
  busy: string | null;
  onText: (personKey: string, text: string) => void;
  onConsent: (consent: boolean) => void;
  onWithdraw: (guestId: string) => void;
}) {
  const t = useTranslations('rsvp');
  const [wanted, setWanted] = useState(false);
  const id = useId();
  const typed = people.some((p) => p.dietary.trim());
  const open = wanted || typed || people.some((p) => p.hasDietary);

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setWanted(true)}
        className="inline-flex min-h-11 items-center gap-2 justify-self-start rounded-m text-left text-body-touch text-text-secondary"
      >
        <Plus size={16} aria-hidden="true" />
        {t('dietary.add')}
      </button>
    );
  }
  return (
    // Not a grid fieldset: WebKit keeps a legend at its first width when the grid narrows, as
    // on turning a phone upright, and the page scrolls sideways.
    <fieldset className="min-w-0 wrap-anywhere">
      <legend className="mb-2 text-body-touch font-medium">{t('dietary.title')}</legend>
      <div className="grid gap-3">
        {people.map((person) => (
          <div key={person.key} className="grid gap-1.5">
            <label htmlFor={`${id}-${person.key}`} className="text-small text-text-secondary">
              {personName(person)}
            </label>
            {person.hasDietary && person.id ? (
              <StoredNote
                name={personName(person)}
                busy={busy === person.id}
                onWithdraw={() => onWithdraw(person.id!)}
              />
            ) : null}
            <input
              id={`${id}-${person.key}`}
              type="text"
              maxLength={500}
              autoComplete="off"
              value={person.dietary}
              placeholder={person.hasDietary ? t('dietary.replace') : t('dietary.placeholder')}
              onChange={(event) => onText(person.key, event.target.value)}
              className={cx(controlClass, controlHeight, '!text-input')}
            />
          </div>
        ))}
        <Checkbox
          size="lg"
          checked={consent}
          onChange={(event) => onConsent(event.target.checked)}
          aria-describedby={`${id}-note`}
          label={<span className="text-body-touch">{t('dietary.consent')}</span>}
        />
        <p id={`${id}-note`} className="text-caption text-text-muted">
          {t(`dietary.${note}`)}
        </p>
        <p role="status" className="text-small text-warn empty:hidden">
          {typed && !consent ? t('dietary.notSaved') : ''}
        </p>
      </div>
    </fieldset>
  );
}
