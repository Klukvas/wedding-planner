import { describe, expect, it } from 'vitest';
import {
  openerOf,
  returnFocus,
  type FocusPage,
  type FocusTarget,
} from '../src/components/ui/dialog.js';

/** Just enough of a page: what is attached, what has focus, and a hook for changes. */
function page() {
  let changed: (() => void) | null = null;
  const body = element('body');
  const state = { active: body as FocusTarget };
  function element(name: string, { focusable = true } = {}) {
    const node = {
      name,
      isConnected: true,
      attributes: new Map<string, string>(),
      hasAttribute: (key: string) => node.attributes.has(key),
      setAttribute: (key: string, value: string) => void node.attributes.set(key, value),
      focus: () => {
        if (node.isConnected && focusable) state.active = node;
      },
    };
    return node;
  }
  const main = element('main');
  const doc: FocusPage = {
    body,
    get activeElement() {
      return state.active;
    },
    querySelector: () => main,
  };
  return {
    doc,
    main,
    element,
    watch: (onChange: () => void) => {
      changed = onChange;
      return () => (changed = null);
    },
    remove(node: ReturnType<typeof element>) {
      node.isConnected = false;
      if (state.active === node) state.active = body;
      changed?.();
    },
    get watching() {
      return changed !== null;
    },
  };
}

describe('focus after a dialog closes', () => {
  it('takes the last element focused outside the dialog as the opener', () => {
    const inside = {};
    const [first, menuButton] = [{}, {}];
    const dialog = { contains: (node: unknown) => node === inside };
    expect(openerOf([first, menuButton, inside], dialog)).toBe(menuButton);
    expect(openerOf([inside], dialog)).toBeNull();
  });

  it('goes back to the opener', () => {
    const p = page();
    const button = p.element('button');
    returnFocus(button, p.doc, p.watch);
    expect(p.doc.activeElement).toBe(button);
  });

  it('goes to the page content when the opener is gone or cannot take it', () => {
    const p = page();
    const removed = p.element('removed');
    p.remove(removed);
    returnFocus(removed, p.doc, p.watch);
    expect(p.doc.activeElement).toBe(p.main);
    expect(p.main.attributes.get('tabindex')).toBe('-1');

    const q = page();
    returnFocus(q.element('disabled', { focusable: false }), q.doc, q.watch);
    expect(q.doc.activeElement).toBe(q.main);
  });

  it('moves on to the content when the opener disappears a moment later', () => {
    const p = page();
    const button = p.element('delete');
    returnFocus(button, p.doc, p.watch);
    p.remove(button);
    expect(p.doc.activeElement).toBe(p.main);
    expect(p.watching).toBe(false);
  });

  it('leaves focus alone once the person has moved on', () => {
    const p = page();
    const [button, elsewhere] = [p.element('button'), p.element('elsewhere')];
    returnFocus(button, p.doc, p.watch);
    elsewhere.focus();
    p.remove(button);
    expect(p.doc.activeElement).toBe(elsewhere);
    expect(p.watching).toBe(false);
  });
});
