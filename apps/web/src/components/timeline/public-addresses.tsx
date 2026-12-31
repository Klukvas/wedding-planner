import type { PublicAddressDto } from '@wp/core/contracts/timeline';
import { MapPin } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { eventLocation } from '../invitation/event-details';
import { recipientMap } from './share-model';

export function PublicAddresses({
  addresses,
  describe,
}: {
  addresses: PublicAddressDto[];
  describe: (event: PublicAddressDto) => string;
}) {
  const t = useTranslations('timeline');
  return (
    <section id="addresses" aria-labelledby="addresses-title" className="scroll-mt-4">
      <h2 id="addresses-title" className="mb-2 font-display text-display-s">
        {t('public.addresses')}
      </h2>
      <ul className="divide-y divide-line border-y border-line-strong">
        {addresses.map((address, index) => {
          const url = recipientMap(address);
          const place = eventLocation(address);
          return (
            <li key={index} className="break-inside-avoid py-3">
              <h3 className="text-small text-text-muted tabular-nums">{describe(address)}</h3>
              {place || !url ? (
                <p className="mt-1 text-body-touch">{place || t('public.noAddress')}</p>
              ) : null}
              {url ? (
                <a
                  href={url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex min-h-11 items-center gap-2 rounded-m text-link underline decoration-link/40 underline-offset-4 hover:decoration-link print:hidden"
                >
                  <MapPin size={16} aria-hidden="true" />
                  {t('public.map')}
                </a>
              ) : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
