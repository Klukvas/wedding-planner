import type { PublicDayContactDto } from '@wp/core/contracts/timeline';
import { Phone } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { buttonClass } from '../ui/button';
import { callHref } from './contact-model';

export function PublicContacts({
  contacts,
  describe,
}: {
  contacts: PublicDayContactDto[];
  describe: (event: NonNullable<PublicDayContactDto['event']>) => string;
}) {
  const t = useTranslations('timeline');
  return (
    <section id="contacts" aria-labelledby="contacts-title" className="scroll-mt-4">
      <h2 id="contacts-title" className="mb-2 font-display text-display-s">
        {t('contacts.title')}
      </h2>
      <ul className="divide-y divide-line border-y border-line-strong">
        {contacts.map((contact, index) => {
          const href = callHref(contact.phoneE164);
          return (
            <li key={index} className="grid break-inside-avoid grid-cols-1 gap-1 py-4">
              <h3 className="text-body-touch font-medium">{contact.name}</h3>
              <p className="text-small text-text-secondary">
                {[t(`contacts.roles.${contact.role}`), contact.company].filter(Boolean).join(' · ')}
              </p>
              {contact.event ? (
                <p className="text-small tabular-nums">
                  {[
                    contact.arrivalTime && t('contacts.arrives', { time: contact.arrivalTime }),
                    describe(contact.event),
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </p>
              ) : null}
              {contact.callFor ? (
                <p className="whitespace-pre-line">
                  {t('public.callFor', { topic: contact.callFor })}
                </p>
              ) : null}
              {contact.phoneE164 ? (
                <div className="mt-1 flex flex-wrap items-center justify-between gap-2">
                  <span className="text-body-touch tabular-nums select-all">
                    {contact.phoneE164}
                  </span>
                  {href ? (
                    <a
                      href={href}
                      aria-label={t('public.callName', { name: contact.name })}
                      className={`${buttonClass({ variant: 'secondary' })} min-h-11 print:hidden`}
                    >
                      <Phone size={16} aria-hidden="true" />
                      {t('public.call')}
                    </a>
                  ) : null}
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
