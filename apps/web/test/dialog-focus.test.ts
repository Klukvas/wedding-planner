import { describe, expect, it } from 'vitest';
import {
  openerHolder,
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
    remove(...nodes: ReturnType<typeof element>[]) {
      for (const node of nodes) {
        node.isConnected = false;
        if (state.active === node) state.active = body;
      }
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

describe('a confirmation over a form', () => {
  /** A row opens the form, its Delete button opens the confirmation. */
  function nested() {
    const p = page();
    const [row, remove, field, cancel] = ['row', 'delete', 'field', 'cancel'].map((name) =>
      Object.assign(p.element(name), { contains: () => false }),
    ) as unknown as [Part, Part, Part, Part];
    const content = (name: string, inside: Part[]) =>
      Object.assign(p.element(name), {
        contains: (node: Part) => inside.includes(node),
      }) as unknown as Part;
    const history: Part[] = [row];
    const formNode = content('form', [field, remove]);
    Object.assign(remove, { closest: () => formNode });
    const confirmNode = content('confirm', [cancel]);
    const form = openerHolder<Part>(history);
    const confirm = openerHolder<Part>(history);
    const focus = (node: Part) => {
      node.focus();
      history.push(node);
    };
    // What Radix does to the ref of a content element that renders again.
    const rerender = () => {
      form.attach(null);
      form.attach(formNode);
    };
    form.attach(formNode);
    focus(field);
    focus(remove);
    confirm.attach(confirmNode);
    focus(cancel);
    rerender();
    return { p, row, remove, cancel, formNode, form, confirm, rerender };
  }
  type Part = ReturnType<ReturnType<typeof page>['element']> & {
    contains(node: unknown): boolean;
  };

  it('returns to the button on cancel and to the row on close', () => {
    const { p, row, remove, cancel, formNode, form, confirm, rerender } = nested();
    p.remove(cancel);
    returnFocus(confirm.current(), p.doc, p.watch);
    expect(p.doc.activeElement).toBe(remove);
    rerender();
    p.remove(formNode, remove);
    returnFocus(form.current(), p.doc, p.watch);
    expect(p.doc.activeElement).toBe(row);
  });

  it('goes to the content when what was deleted took the opener with it', () => {
    const { p, row, remove, cancel, formNode, form, confirm } = nested();
    p.remove(cancel, formNode, remove, row);
    returnFocus(confirm.current(), p.doc, p.watch);
    returnFocus(form.current(), p.doc, p.watch);
    expect(p.doc.activeElement).toBe(p.main);
  });

  it('stays inside the form when only its button is gone', () => {
    const { p, remove, cancel, formNode, confirm } = nested();
    p.remove(cancel, remove);
    returnFocus(confirm.current(), p.doc, p.watch);
    expect(p.doc.activeElement).toBe(formNode);
  });

  it('reads the opener again when the dialog is opened again', () => {
    const history: { contains(node: unknown): boolean }[] = [];
    const node = () => ({ contains: () => false });
    const [first, second] = [node(), node()];
    const holder = openerHolder(history);
    history.push(first);
    holder.attach(node());
    history.push(second);
    holder.attach(node());
    expect(holder.current()).toBe(second);
  });
});
