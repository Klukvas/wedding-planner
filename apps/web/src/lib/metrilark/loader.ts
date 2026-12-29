/**
 * Adds and removes the Metrilark script in the browser. Free of React and of the real DOM types,
 * so tests drive it with plain fakes of the window and the document.
 */
import {
  campaignOk,
  isCountedPath,
  METRILARK_ENDPOINT,
  METRILARK_INTEGRITY,
  METRILARK_SCRIPT,
} from './config';

export interface Metrilark {
  pageview(): void;
  flush(): void;
  destroy(): void;
}

export interface CounterScript {
  src: string;
  integrity: string;
  crossOrigin: string | null;
  nonce?: string;
  async: boolean;
  dataset: Record<string, string | undefined>;
  addEventListener(type: 'load', listener: () => void): void;
  removeAttribute(name: string): void;
  remove(): void;
}

export interface CounterDocument {
  createElement(tag: 'script'): CounterScript;
  head: { appendChild(node: CounterScript): unknown };
}

export interface CounterWindow {
  location: { pathname: string; search: string; hash: string };
  navigator: { doNotTrack?: string | null; globalPrivacyControl?: boolean };
  performance?: { getEntriesByType(type: string): ArrayLike<{ name: string }> };
  setTimeout(handler: () => void, timeout: number): unknown;
  metrilark?: Metrilark;
}

type State = {
  mounts: number;
  script: CounterScript;
  loaded: boolean;
  torn: boolean;
  /** Path and query of the last page counted, so a remount of the same page adds nothing. */
  counted: string | null;
};

// One script per document, shared by every page that mounts the counter in it.
const states = new WeakMap<CounterWindow, State>();

/**
 * The document keeps the policy it was served with. One that started on a private page has no
 * room for the counter, so it never loads there, even after moving to a public page.
 */
function entryCounted(win: CounterWindow): boolean {
  const entry = win.performance?.getEntriesByType('navigation')[0];
  if (!entry) return false;
  try {
    return isCountedPath(new URL(entry.name).pathname);
  } catch {
    return false;
  }
}

function mayCount(win: CounterWindow): boolean {
  const { navigator, location } = win;
  const dnt = navigator.doNotTrack;
  if (dnt === '1' || dnt === 'yes' || navigator.globalPrivacyControl === true) return false;
  return entryCounted(win) && isCountedPath(location.pathname) && campaignOk(location.search);
}

const pageOf = (win: CounterWindow) => win.location.pathname + win.location.search;

const hasDiagnostics = (hash: string) =>
  new URLSearchParams(hash.replace(/^#/, '')).has('mlk_diag');

function track(win: CounterWindow, state: State): void {
  if (!state.loaded || state.torn || state.mounts === 0 || !mayCount(win)) return;
  const page = pageOf(win);
  const counter = win.metrilark;
  if (state.counted === page || !counter) return;
  state.counted = page;
  counter.pageview();
  // Their queue waits a second; a visitor who leaves sooner would otherwise not be counted.
  counter.flush();
}

function stop(win: CounterWindow): void {
  // Stops the visible-time report that would otherwise follow the visitor to a private page.
  win.metrilark?.destroy();
  delete win.metrilark;
}

function teardown(win: CounterWindow, state: State): void {
  state.torn = true;
  states.delete(win);
  // A script that is still downloading runs anyway; without a project it starts nothing.
  state.script.removeAttribute('data-project');
  state.script.remove();
  if (state.loaded) stop(win);
}

function create(win: CounterWindow, doc: CounterDocument, key: string, nonce?: string): State {
  const script = doc.createElement('script');
  const state: State = { mounts: 0, script, loaded: false, torn: false, counted: null };
  // With a diagnostics fragment the script counts the page itself as it starts.
  if (hasDiagnostics(win.location.hash)) state.counted = pageOf(win);
  script.addEventListener('load', () => {
    // Torn down before it loaded: without a project it started nothing, and the counter now
    // running belongs to a newer script.
    if (state.torn) return;
    state.loaded = true;
    track(win, state);
  });
  script.src = METRILARK_SCRIPT;
  script.integrity = METRILARK_INTEGRITY;
  script.crossOrigin = 'anonymous';
  if (nonce) script.nonce = nonce;
  script.async = true;
  script.dataset.project = key;
  script.dataset.endpoint = METRILARK_ENDPOINT;
  script.dataset.mode = 'manual';
  states.set(win, state);
  doc.head.appendChild(script);
  return state;
}

/**
 * Counts the current page once and returns the cleanup. Every check runs before the script is
 * added, because with a diagnostics fragment the script sends a page view as soon as it runs.
 */
export function mountCounter(
  win: CounterWindow,
  doc: CounterDocument,
  options: { key: string; nonce?: string },
): () => void {
  if (!mayCount(win)) return () => {};
  const state = states.get(win) ?? create(win, doc, options.key, options.nonce);
  state.mounts += 1;
  track(win, state);

  let unmounted = false;
  return () => {
    if (unmounted) return;
    unmounted = true;
    state.mounts -= 1;
    // Deferred, so a remount right away (StrictMode, the next public page) keeps the script.
    if (state.mounts === 0) {
      win.setTimeout(() => {
        if (state.mounts === 0 && !state.torn) teardown(win, state);
      }, 0);
    }
  };
}
