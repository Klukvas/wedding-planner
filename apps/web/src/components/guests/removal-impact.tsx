import type { GuestRemovalImpact } from '@wp/core/contracts/guests';
import { useTranslations } from 'next-intl';

export function RemovalImpact({ impact, names }: { impact: GuestRemovalImpact; names?: string[] }) {
  const t = useTranslations('guests.removal');
  const { seats, dietaryNotes, dayContacts } = impact;
  const people = impact.guestNames?.length ? impact.guestNames : names;
  return (
    <span className="grid gap-2 wrap-anywhere" aria-live="polite">
      {people?.length ? (
        <span className="max-h-40 overflow-y-auto">{people.join(', ')}</span>
      ) : null}
      {seats ? <span>{t('seats', { count: seats })}</span> : null}
      {dietaryNotes ? <span>{t('notes', { count: dietaryNotes })}</span> : null}
      {dayContacts === undefined ? (
        <span>{t('linked')}</span>
      ) : dayContacts ? (
        <span>{t('contacts', { count: dayContacts })}</span>
      ) : null}
    </span>
  );
}
