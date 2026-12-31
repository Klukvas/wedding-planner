'use client';

import { useTranslations } from 'next-intl';
import { Checkbox } from '../ui/checkbox';
import type { Person } from './form-state';

/** A yes for the whole household in one tap, narrowed person by person only if wanted. */
export function Need({
  label,
  field,
  people,
  personName,
  onChange,
}: {
  label: string;
  field: 'transfer' | 'lodging';
  people: readonly Person[];
  personName: (person: Person) => string;
  onChange: (personKeys: readonly string[], value: boolean) => void;
}) {
  const t = useTranslations('rsvp');
  const any = people.some((p) => p[field]);
  return (
    <div className="min-w-0">
      <Checkbox
        size="lg"
        checked={any}
        onChange={(event) =>
          onChange(
            people.map((p) => p.key),
            event.target.checked,
          )
        }
        label={<span className="text-body-touch">{label}</span>}
      />
      {any && people.length > 1 ? (
        <fieldset className="ml-8 flex min-w-0 flex-wrap gap-2">
          <legend className="sr-only">
            {label}. {t('extras.who')}
          </legend>
          {people.map((person) => (
            <label
              key={person.key}
              className="inline-flex min-h-11 cursor-pointer items-center rounded-pill border border-control bg-surface px-4 text-body has-checked:border-accent has-checked:bg-accent has-checked:text-text-on-ink has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-accent"
            >
              <input
                type="checkbox"
                className="sr-only"
                checked={person[field]}
                onChange={(event) => onChange([person.key], event.target.checked)}
              />
              <span className="min-w-0 wrap-anywhere">{personName(person)}</span>
            </label>
          ))}
        </fieldset>
      ) : null}
    </div>
  );
}
