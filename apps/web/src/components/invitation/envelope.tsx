'use client';

import { useCallback, useEffect, useState } from 'react';
import css from './envelope.module.css';

export interface EnvelopeProps {
  householdPublicId: string;
  initials: readonly [string, string];
  names: string;
  labels: { open: string; skip: string };
}

/**
 * A paper envelope over the invitation. Opening works through `#invitation` and CSS alone, so a
 * tap before the script has loaded is not lost; the script only remembers that it happened.
 * The invitation itself is rendered underneath, so this never delays it.
 */
export function Envelope({ householdPublicId, initials, names, labels }: EnvelopeProps) {
  const [gone, setGone] = useState(false);

  const remember = useCallback(() => {
    const secure = window.location.protocol === 'https:' ? '; Secure' : '';
    document.cookie = `wp_env_${householdPublicId}=1; Path=/g/; Max-Age=31536000; SameSite=Lax${secure}`;
  }, [householdPublicId]);

  useEffect(() => {
    if (window.location.hash === '#invitation') remember();
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      remember();
      setGone(true);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [remember]);

  if (gone) return null;
  return (
    <div
      className={css.overlay}
      data-envelope
      onAnimationEnd={(event) => {
        if (event.target === event.currentTarget) setGone(true);
      }}
    >
      <div className={css.scene} aria-hidden="true">
        <div className={css.envelope}>
          <div className={css.back} />
          <svg className={css.flapOpen} viewBox="0 0 100 44" preserveAspectRatio="none">
            <path d="M0 44L48 4Q50 2 52 4L100 44Z" />
          </svg>
          <div className={css.letter}>
            <span>{names}</span>
          </div>
          <svg className={css.pocket} viewBox="0 0 100 70" preserveAspectRatio="none">
            <path className={css.side} d="M0 0L50 39L0 70Z" />
            <path className={css.side} d="M100 0L50 39L100 70Z" />
            <path d="M0 70L47 34Q50 32 53 34L100 70Z" />
          </svg>
          <svg className={css.flap} viewBox="0 0 100 44" preserveAspectRatio="none">
            <path d="M0 0H100L53 41Q50 43.5 47 41Z" />
          </svg>
          <div className={css.seal}>
            <span>
              {initials[0]}
              <i>·</i>
              {initials[1]}
            </span>
          </div>
        </div>
        <p className={css.names}>{names}</p>
      </div>
      <a href="#invitation" className={css.open} onClick={remember}>
        <span>{labels.open}</span>
      </a>
      <a href="#start" className={css.skip} onClick={remember}>
        {labels.skip}
      </a>
    </div>
  );
}
