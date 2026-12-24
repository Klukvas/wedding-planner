'use client';

import type { Focus, SiteImage } from '@wp/core/contracts/site';
import { focusOf } from '@wp/core/site/media';
import type { KeyboardEvent, MouseEvent } from 'react';
import { Picture } from '@/templates/picture';

const STEP = 0.05;

const clamp = (value: number) => Math.round(Math.min(1, Math.max(0, value)) * 1000) / 1000;

const MOVES: Record<string, readonly [number, number]> = {
  ArrowLeft: [-STEP, 0],
  ArrowRight: [STEP, 0],
  ArrowUp: [0, -STEP],
  ArrowDown: [0, STEP],
};

/** The whole photograph with the point every crop keeps: tap it, or move it with the arrows. */
export function FocusPicker({
  image,
  label,
  onChange,
}: {
  image: SiteImage;
  /** Accessible name carrying the current position, in per cent. */
  label: (x: number, y: number) => string;
  /** The point is part of the editor's draft: saved, retried and reported with the rest of it. */
  onChange: (focus: Focus) => void;
}) {
  const point = focusOf(image);

  const tap = (event: MouseEvent<HTMLButtonElement>) => {
    // A click made by Enter or Space has no position.
    if (event.detail === 0) return;
    const box = event.currentTarget.getBoundingClientRect();
    onChange({
      x: clamp((event.clientX - box.left) / box.width),
      y: clamp((event.clientY - box.top) / box.height),
    });
  };
  const keys = (event: KeyboardEvent) => {
    const move = MOVES[event.key];
    if (!move) return;
    event.preventDefault();
    onChange({ x: clamp(point.x + move[0]), y: clamp(point.y + move[1]) });
  };

  const x = Math.round(point.x * 100);
  const y = Math.round(point.y * 100);
  return (
    <>
      <button
        type="button"
        onClick={tap}
        onKeyDown={keys}
        aria-label={label(x, y)}
        className="relative block w-full cursor-crosshair overflow-hidden rounded-m bg-surface-sunken"
        // As tall as 360px at most, and always exactly the shape of the photograph.
        style={{ maxWidth: Math.round((360 * image.width) / image.height) }}
      >
        <Picture
          image={image}
          sizes="360px"
          alt=""
          className="block [&_img]:block [&_img]:h-auto [&_img]:w-full"
        />
        <span
          aria-hidden="true"
          className="pointer-events-none absolute size-11 -translate-1/2 rounded-full border-2 border-surface outline-2 outline-text after:absolute after:top-1/2 after:left-1/2 after:size-1.5 after:-translate-1/2 after:rounded-full after:bg-surface after:outline-2 after:outline-text"
          style={{ left: `${x}%`, top: `${y}%` }}
        />
      </button>
      <span role="status" className="sr-only">
        {label(x, y)}
      </span>
    </>
  );
}
