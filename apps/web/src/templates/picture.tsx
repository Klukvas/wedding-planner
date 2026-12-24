import type { Focus, SiteImage } from '@wp/core/contracts/site';
import type { CSSProperties } from 'react';
import { preload } from 'react-dom';
import '@/components/site/crop.css';

const sources = (image: SiteImage, format: string) =>
  image.widths.map((width) => `${image.src}/${width}.${format} ${width}w`).join(', ');

/** A stored picture in the best format and size; dimensions are set so nothing jumps. */
export function Picture({
  image,
  sizes,
  className,
  focus,
  priority = false,
  alt = image.alt,
}: {
  image: SiteImage;
  sizes: string;
  className?: string;
  /** Fills a frame the layout sizes, keeping this point in view (`focusOf` the picture). */
  focus?: Focus;
  priority?: boolean;
  alt?: string;
}) {
  // The browser does not look ahead into <picture>, so the largest paint is announced by hand.
  if (priority) {
    preload(`${image.src}/${image.widths.at(-1)}.avif`, {
      as: 'image',
      type: 'image/avif',
      imageSrcSet: sources(image, 'avif'),
      imageSizes: sizes,
      fetchPriority: 'high',
    });
  }
  return (
    <picture
      className={className}
      // The stylesheet knows a cropped frame by these properties.
      style={
        focus &&
        ({
          '--fx': focus.x,
          '--fy': focus.y,
          '--ar': image.width / image.height,
        } as CSSProperties)
      }
    >
      <source type="image/avif" srcSet={sources(image, 'avif')} sizes={sizes} />
      <img
        src={`${image.src}/${image.widths.at(-1)}.webp`}
        srcSet={sources(image, 'webp')}
        sizes={sizes}
        width={image.width}
        height={image.height}
        alt={alt}
        loading={priority ? 'eager' : 'lazy'}
        fetchPriority={priority ? 'high' : undefined}
        decoding={priority ? 'sync' : 'async'}
      />
    </picture>
  );
}
