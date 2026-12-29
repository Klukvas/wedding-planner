import type { StaticImageData } from 'next/image';
import { cx } from '@/components/ui/cx';
import css from './landing.module.css';

export interface Shot {
  avif: StaticImageData;
  webp: StaticImageData;
}

const MOBILE = '(max-width: 899px)';

/**
 * A capture of a real product screen. With `phone`, narrow windows get the phone screen instead
 * of a shrunken desktop one. Every picture has its dimensions, so nothing jumps.
 */
export function Screen({
  shot,
  phone,
  alt,
  frame,
  priority = false,
  className,
}: {
  shot: Shot;
  phone?: Shot;
  alt: string;
  /** `card` is an invitation: paper has no frame and no corners. */
  frame: 'phone' | 'art' | 'card';
  priority?: boolean;
  className?: string;
}) {
  // A source without a size takes the img's, so only a source of another shape carries one.
  const source = (image: StaticImageData, type: string, media?: string) => {
    const own = image.width !== shot.webp.width || image.height !== shot.webp.height;
    return (
      <source
        type={type}
        media={media}
        srcSet={image.src}
        width={own ? image.width : undefined}
        height={own ? image.height : undefined}
      />
    );
  };
  return (
    <div
      className={cx(
        frame === 'card' && css.sheet,
        frame === 'phone' && css.phone,
        frame === 'art' && css.art,
        className,
      )}
    >
      <picture>
        {phone ? (
          <>
            {source(phone.avif, 'image/avif', MOBILE)}
            {source(phone.webp, 'image/webp', MOBILE)}
          </>
        ) : null}
        {source(shot.avif, 'image/avif')}
        <img
          src={shot.webp.src}
          width={shot.webp.width}
          height={shot.webp.height}
          alt={alt}
          loading={priority ? 'eager' : 'lazy'}
          fetchPriority={priority ? 'high' : undefined}
          decoding="async"
        />
      </picture>
    </div>
  );
}
