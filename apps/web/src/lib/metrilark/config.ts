/** The optional Metrilark page counter: what may load it, and where. Pure, so the proxy, the
 * server render and the browser share one answer. */
import { LOCALES } from '@wp/config/locales';
import { PUBLIC_PAGES } from '../../components/landing/site';

type Env = Record<string, string | undefined>;

export const METRILARK_ORIGIN = 'https://in.metrilark.com';
// Pinned version with its hash: a changed file on their side is refused by the browser.
export const METRILARK_SCRIPT = `${METRILARK_ORIGIN}/js/v0.2.0/script.js`;
export const METRILARK_INTEGRITY =
  'sha384-Xbdm0QSKmP+HpNeh0h6m7EgSl+O6nGuaBn9MExl+2ncNlQfhpCgp7fUwLNbIGBm7';
export const METRILARK_ENDPOINT = `${METRILARK_ORIGIN}/v1/events`;
export const METRILARK_KEY_ENV = 'METRILARK_PROJECT_KEY';

/**
 * Request header through which the proxy tells rendering that this page may count. The proxy
 * removes whatever a client sent under this name before anything else.
 */
export const COUNTER_HEADER = 'x-wp-counter';

const KEY_FORMAT = /^mlk_(prod|stg)_pk_[0-9a-hjkmnp-tv-z]{33}$/;

/** A problem with the configured key, naming the setting and never its value. */
export function metrilarkKeyProblem(env: Env = process.env): string | null {
  const key = env[METRILARK_KEY_ENV] ?? '';
  if (key === '' || KEY_FORMAT.test(key)) return null;
  return `${METRILARK_KEY_ENV} must look like mlk_prod_pk_… or mlk_stg_pk_… (or be empty)`;
}

/** The project key, or undefined when the counter is off. Read at run time, never at build. */
export function metrilarkKey(env: Env = process.env): string | undefined {
  const key = env[METRILARK_KEY_ENV] ?? '';
  return KEY_FORMAT.test(key) ? key : undefined;
}

// An allow-list of exact paths: a new page stays uncounted until someone adds it here on purpose.
const COUNTED_PATHS: ReadonlySet<string> = new Set(
  LOCALES.flatMap((locale) => Object.values(PUBLIC_PAGES).map((page) => `/${locale}${page}`)),
);

export const isCountedPath = (pathname: string) => COUNTED_PATHS.has(pathname);

const CAMPAIGN_PARAMS = [
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_term',
  'utm_content',
  'ref',
] as const;
// Short lower-case labels only. No five digits in a row and no long runs keep invitation, share
// and reset tokens (and names pasted by mistake) out of what the counter records.
const CAMPAIGN_VALUE = /^(?!.*\d{5})[a-z][a-z0-9]{0,11}(?:[._-][a-z0-9]{1,12}){0,3}$/;

/** True when every campaign value the counter would record is a harmless public label. */
export function campaignOk(search: string | URLSearchParams): boolean {
  const params = typeof search === 'string' ? new URLSearchParams(search) : search;
  return CAMPAIGN_PARAMS.every((name) =>
    params.getAll(name).every((value) => value === '' || CAMPAIGN_VALUE.test(value)),
  );
}

/** Whether the proxy may open the policy for the counter on this request. */
export function counterAllowed(request: {
  key: string | undefined;
  host: string | null;
  origin: string;
  pathname: string;
  dnt: string | null;
  gpc: string | null;
}): boolean {
  if (!request.key || !request.host) return false;
  if (request.dnt?.trim() === '1' || request.gpc?.trim() === '1') return false;
  if (!isCountedPath(request.pathname)) return false;
  try {
    // Only the public name: preview hosts, raw addresses and studio subdomains stay uncounted.
    const ours = new URL(request.origin).hostname.toLowerCase();
    return new URL(`http://${request.host}`).hostname.toLowerCase() === ours;
  } catch {
    return false;
  }
}
