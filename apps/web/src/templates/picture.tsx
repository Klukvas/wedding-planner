import type { SiteImage } from '@wp/core/contracts/site';
import { preload } from 'react-dom';

const sources = (image: SiteImage, format: string) =>
  image.widths.map((width) => `${image.src}/${width}.${format} ${width}w`).join(', ');

/** A stored picture in the best format and size; dimensions are set so nothing jumps. */
export function Picture({
  image,
  sizes,
  className,
  priority = false,
  alt = image.alt,
}: {
  image: SiteImage;
  sizes: string;
  className?: string;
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
  const { focus } = image;
  return (
    <picture className={className}>
      <source type="image/avif" srcSet={sources(image, 'avif')} sizes={sizes} />
      <img
        src={`${image.src}/${image.widths.at(-1)}.webp`}
        srcSet={sources(image, 'webp')}
        sizes={sizes}
        width={image.width}
        height={image.height}
        alt={alt}
        // Every crop (object-fit: cover) keeps this point of the photograph in view.
        style={focus && { objectPosition: `${focus.x * 100}% ${focus.y * 100}%` }}
        loading={priority ? 'eager' : 'lazy'}
        fetchPriority={priority ? 'high' : undefined}
        decoding={priority ? 'sync' : 'async'}
      />
    </picture>
  );
}
