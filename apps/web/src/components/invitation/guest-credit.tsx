import { getBrand } from '@wp/config/brand';
import type { Locale } from '@wp/config/locales';
import type { GuestViewDto } from '@wp/core/contracts/rsvp';
import { BrandCredit } from './brand-credit';
import { siteTranslator } from './card-data';
import { siteOf } from './guest-data';

/** The signature of pages that have no invitation card: the answer form and the closed page. */
export async function GuestCredit({ view, locale }: { view: GuestViewDto; locale: Locale }) {
  const site = siteOf(view);
  return (
    <footer className="grid justify-items-center px-5 pt-6 pb-8 text-center">
      <BrandCredit
        brand={site?.brand}
        watermark={site?.watermark ?? false}
        product={getBrand().name}
        st={await siteTranslator(locale)}
      />
    </footer>
  );
}
