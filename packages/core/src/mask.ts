/**
 * Removes secrets carried in URLs before they reach logs, error reports or job payload dumps.
 * Applies to absolute and relative URLs.
 */
const PATH_PATTERNS: RegExp[] = [
  /(\/(?:i|t|find)\/)[^/?#\s"']+/g,
  /(\/(?:unsubscribe|consent|verify|reset|join)\/)[^/?#\s"']+/g,
  /(\/(?:public\/)?(?:invite-links|timeline-shares|finder|unsubscribe|consent)\/)[^/?#\s"']+/g,
];
const QUERY_PATTERN = /([?&#](?:token|code|key|signature|q)=)[^&#\s"']+/gi;

export function maskUrl(value: string): string {
  let out = value;
  for (const pattern of PATH_PATTERNS) out = out.replace(pattern, '$1[redacted]');
  return out.replace(QUERY_PATTERN, '$1[redacted]');
}
