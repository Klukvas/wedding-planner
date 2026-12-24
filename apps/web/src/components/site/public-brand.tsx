import type { BrandDto } from '@wp/core/contracts/studio';
import { BrandMark } from '@/components/access/brand-mark';

/**
 * A studio's mark at the head of a public page. A logo speaks for itself: writing the name
 * beside it says the studio twice, since most logos are the name.
 */
export function PublicBrand({ brand }: { brand: BrandDto }) {
  if (!brand.logoUrl) return <BrandMark brand={brand} />;
  return (
    // eslint-disable-next-line @next/next/no-img-element -- served by the API, already sized
    <img src={brand.logoUrl} alt={brand.name} className="h-10 w-auto max-w-44 object-contain" />
  );
}

/**
 * The plan that pays to hide the product's name hides it from the tab title too; otherwise the
 * layout appends it as everywhere.
 */
export function brandedTitle(title: string, brand: BrandDto) {
  return brand.source === 'studio' && !brand.poweredBy
    ? { absolute: `${title} · ${brand.name}` }
    : title;
}
