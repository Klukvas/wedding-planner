'use client';

import { useEffect, useRef } from 'react';

/**
 * Typing sends the send bar to the end of the form (paper.module.css). Scrolling brings it back
 * to the edge as soon as it would cover nothing that has the focus. Not on blur: a press moves
 * the focus first, and a bar that moved then would lose the press.
 */
export function useSendBarReturn() {
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => {
    const comeBack = () => {
      const element = form.current;
      const bar = element?.querySelector<HTMLElement>('[data-send-bar]');
      if (!element || !bar || element.dataset.keys !== '1') return;
      const focused = document.activeElement;
      if (focused && element.contains(focused) && !bar.contains(focused)) {
        const box = (focused.closest('label') ?? focused).getBoundingClientRect();
        if (box.bottom > window.innerHeight - bar.offsetHeight && box.top < window.innerHeight) {
          return;
        }
      }
      element.dataset.keys = '';
    };
    window.addEventListener('scroll', comeBack, { passive: true });
    return () => window.removeEventListener('scroll', comeBack);
  }, []);
  return form;
}
