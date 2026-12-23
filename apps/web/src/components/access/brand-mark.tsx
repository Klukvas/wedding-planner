import type { BrandDto } from '@wp/core/contracts/studio';
import { Monogram } from '@/components/ui/avatar';
import { cx } from '@/components/ui/cx';

/** A studio's logo, or its initial while there is none, with its name. */
export function BrandMark({
  brand,
  className,
}: {
  brand: Pick<BrandDto, 'name' | 'logoUrl'>;
  className?: string;
}) {
  return (
    <span
      className={cx('flex max-w-full min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1', className)}
    >
      {brand.logoUrl ? (
        // eslint-disable-next-line @next/next/no-img-element -- served by the API, already sized
        <img src={brand.logoUrl} alt="" className="h-8 w-auto max-w-24 shrink-0 object-contain" />
      ) : (
        <Monogram names={[brand.name.replace(/^[^\p{L}\p{N}]+/u, '')]} shape="square" size="sm" />
      )}
      <span className="max-w-full min-w-0 text-small font-medium wrap-anywhere">{brand.name}</span>
    </span>
  );
}
