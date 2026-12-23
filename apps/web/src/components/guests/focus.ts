/**
 * Where focus goes when what held it is gone: a deleted row, a cleared selection bar, a panel
 * opened from a menu. Without this it lands on the top of the document.
 */

/** The households nearest to the first of `from`, in the order they should be tried. */
export function nearest(
  order: readonly string[],
  from: readonly string[],
  gone: readonly string[] = [],
): string[] {
  const at = order.findIndex((id) => from.includes(id));
  const around = at < 0 ? order : [...order.slice(at), ...order.slice(0, at).reverse()];
  return around.filter((id) => !gone.includes(id));
}

const visible = (element: Element | null | undefined): element is HTMLElement =>
  element instanceof HTMLElement && element.getClientRects().length > 0;

/** The first of these households that is listed, and in it the first of `parts` on screen. */
export function rowTarget(ids: readonly string[], ...parts: string[]): HTMLElement | null {
  for (const id of ids) {
    const row = document.querySelector(`[data-household="${id}"]`);
    for (const part of parts) {
      const found = row?.querySelector(part);
      if (visible(found)) return found;
    }
  }
  return null;
}

const OVERLAY = '[role="dialog"], [role="alertdialog"], [role="menu"]';
const STEP_MS = 50;
const TRIES = 60;

export const isTyping = (target: EventTarget | null): boolean =>
  target instanceof HTMLElement &&
  (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) &&
  (target as HTMLInputElement).type !== 'checkbox';

const lost = () => {
  const active = document.activeElement;
  if (!active || active === document.body || active.tagName === 'MAIN') return true;
  // A toast leaving with its button hands focus to the toast list, which is nowhere.
  return active.closest('ol[tabindex="-1"]') !== null;
};

/**
 * Waits until every dialog and menu has closed and handed focus back, and until the target is
 * rendered. With `onlyIfLost` a focus that found its way back by itself is left alone; `behind`
 * counts the dialogs that stay open, such as the panel the target sits in.
 */
export function focusWhenClear(
  find: () => HTMLElement | null,
  {
    fallback,
    onlyIfLost = false,
    behind = 0,
  }: { fallback?: () => void; onlyIfLost?: boolean; behind?: number } = {},
): void {
  let tries = 0;
  let clear = 0;
  const step = () => {
    tries += 1;
    // Two quiet steps in a row: a closing dialog returns focus a moment after it is gone.
    clear = document.querySelectorAll(OVERLAY).length > behind ? 0 : clear + 1;
    const target = clear >= 2 ? find() : null;
    if (clear >= 2 && onlyIfLost && !lost()) return;
    if (target) return target.focus();
    if (tries < TRIES) return void setTimeout(step, STEP_MS);
    if (clear >= 2) fallback?.();
  };
  setTimeout(step, STEP_MS);
}
