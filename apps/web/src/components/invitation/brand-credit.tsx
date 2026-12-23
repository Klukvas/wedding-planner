import type { SiteBrand } from '@wp/core/contracts/site';
import css from './brand-credit.module.css';
import type { Translate } from './translator';

/** Who signs the page: the studio that runs the wedding, and the product that made the page. */
export function BrandCredit({
  brand,
  watermark,
  product,
  st,
}: {
  brand: SiteBrand | undefined;
  /** The free plan's mark. */
  watermark: boolean;
  product: string;
  st: Translate;
}) {
  const name = brand ? st('brand', { name: brand.name }) : null;
  return (
    <>
      {brand ? (
        <span className={css.studio}>
          {brand.logoUrl ? (
            // eslint-disable-next-line @next/next/no-img-element -- served by the API, already sized
            <img src={brand.logoUrl} alt="" loading="lazy" />
          ) : null}
          {brand.website ? (
            <a href={brand.website} target="_blank" rel="noreferrer">
              {name}
            </a>
          ) : (
            name
          )}
        </span>
      ) : null}
      {watermark || brand?.poweredBy ? (
        <a className={css.product} href="/" target="_blank" rel="noreferrer">
          {st('watermark', { brand: product })}
        </a>
      ) : null}
    </>
  );
}
