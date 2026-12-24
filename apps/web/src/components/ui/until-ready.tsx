'use client';

import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { useHydrated } from './use-media-query';

/**
 * On Back after a full page load Safari puts the old values into the server's controls before
 * React takes them over, and React does not look: the screen would say one thing and the next
 * request another. So each control is set back to what the server sent, which is what React
 * holds. `autocomplete="off"` would not do: Safari ignores it on selects and text areas.
 */
function asServerSent(root: HTMLElement) {
  for (const control of root.querySelectorAll('input, select, textarea')) {
    if (control instanceof HTMLSelectElement) {
      const options = [...control.options];
      const sent = options.findIndex((option) => option.defaultSelected);
      control.selectedIndex = sent >= 0 ? sent : options.findIndex((option) => !option.disabled);
    } else if (control instanceof HTMLTextAreaElement) {
      control.value = control.defaultValue;
    } else if (control instanceof HTMLInputElement) {
      if (control.type === 'checkbox' || control.type === 'radio') {
        control.checked = control.defaultChecked;
      } else if (control.type !== 'password' && control.type !== 'file') {
        // A browser restores neither of the two, and a password manager may have filled one.
        control.value = control.defaultValue;
      }
    }
  }
}

/**
 * Server-rendered controls take nothing until React has taken them over: what is typed or ticked
 * before that would be shown but never saved. It must wrap the controls inside their own
 * hydration boundary, so it belongs in a page or a form, not in a layout. `data-wait` keeps the
 * controls looking as they will (base.css).
 */
export function UntilReady({ children }: { children: ReactNode }) {
  const hydrated = useHydrated();
  const fieldset = useRef<HTMLFieldSetElement>(null);
  // True only where the markup came from the server: React draws the first pass as the server did.
  const takingOver = useRef(!hydrated);
  // Before anything can change state: later, the attributes no longer tell what React holds.
  useLayoutEffect(() => {
    if (takingOver.current && fieldset.current) asServerSent(fieldset.current);
  }, []);
  return (
    <fieldset
      ref={fieldset}
      className="contents"
      disabled={!hydrated}
      data-wait={hydrated ? undefined : true}
    >
      {children}
    </fieldset>
  );
}
