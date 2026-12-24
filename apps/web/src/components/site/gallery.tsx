'use client';

import type { Focus, SiteImage } from '@wp/core/contracts/site';
import { ChevronLeft, ChevronRight, X } from 'lucide-react';
import { useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { Picture } from '@/templates/picture';
import css from './gallery.module.css';
import type { SectionLabels } from './labels';

/** A swipe shorter than this is a tap or a tremor. */
const SWIPE = 48;

export function Gallery({
  images,
  names,
  labels,
}: {
  /** Each with its point resolved, so the rule for the default stays out of the guest's script. */
  images: readonly (SiteImage & { focus: Focus })[];
  /** Accessible name of every picture, in order. */
  names: readonly string[];
  labels: SectionLabels;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const from = useRef<number | null>(null);
  const [index, setIndex] = useState<number | null>(null);
  const total = images.length;

  const open = (at: number) => {
    setIndex(at);
    dialog.current?.showModal();
  };
  const step = (by: number) => setIndex((at) => (at === null ? at : (at + by + total) % total));
  const keys = (event: KeyboardEvent) => {
    if (event.key === 'ArrowRight') step(1);
    if (event.key === 'ArrowLeft') step(-1);
  };
  const down = (event: PointerEvent) => {
    from.current = event.clientX;
  };
  const up = (event: PointerEvent) => {
    const start = from.current;
    from.current = null;
    if (start === null) return;
    const moved = event.clientX - start;
    if (Math.abs(moved) > SWIPE) step(moved < 0 ? 1 : -1);
  };

  return (
    <>
      <ul className={css.grid}>
        {images.map((image, i) => (
          <li key={image.id}>
            <button type="button" onClick={() => open(i)} aria-label={names[i]}>
              <Picture
                image={image}
                sizes="(min-width: 900px) 440px, 92vw"
                alt=""
                focus={image.focus}
              />
            </button>
          </li>
        ))}
      </ul>
      <dialog
        ref={dialog}
        className={css.viewer}
        aria-label={labels.viewer}
        onClose={() => setIndex(null)}
        onKeyDown={keys}
      >
        {index === null ? null : (
          <div className={css.stage} onPointerDown={down} onPointerUp={up}>
            <Picture
              key={images[index]!.id}
              image={images[index]!}
              sizes="100vw"
              className={css.full}
              alt={names[index]}
              priority
            />
          </div>
        )}
        <p className={css.count} aria-live="polite">
          {index === null ? '' : `${index + 1} / ${total}`}
        </p>
        <button
          type="button"
          className={css.close}
          aria-label={labels.close}
          onClick={() => dialog.current?.close()}
        >
          <X size={20} aria-hidden="true" />
        </button>
        {total > 1 ? (
          <>
            <button
              type="button"
              className={css.previous}
              aria-label={labels.previous}
              onClick={() => step(-1)}
            >
              <ChevronLeft size={20} aria-hidden="true" />
            </button>
            <button
              type="button"
              className={css.next}
              aria-label={labels.next}
              onClick={() => step(1)}
            >
              <ChevronRight size={20} aria-hidden="true" />
            </button>
          </>
        ) : null}
      </dialog>
    </>
  );
}
