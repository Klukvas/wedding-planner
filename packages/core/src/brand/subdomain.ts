/** Studio subdomains. Pure; uniqueness is the database's job. */

/** Mirrors the CHECK constraint of Studio.subdomain. */
const FORMAT = /^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$/;

/** Names that could be mistaken for the service itself or for infrastructure. */
export const RESERVED_SUBDOMAINS: ReadonlySet<string> = new Set(
  (
    'about abuse account accounts admin api app assets auth autoconfig autodiscover beta billing ' +
    'blog brand cdn checkout contact dashboard demo dev dns docs download email files find ' +
    'ftp guest guests help hostmaster images imap img info invite invites join legal login logout ' +
    'mail media noreply no-reply oauth panel pay payment payments planner pop postmaster preview ' +
    'print privacy prod register root rsvp secure security shop signin signup smtp sso stage ' +
    'staging static status store studio studios support system terms test upload uploads ' +
    'webmaster webhook webhooks wedding weddings www www1 www2 ns1 ns2'
  ).split(' '),
);

export type SubdomainProblem = 'subdomain_format' | 'subdomain_reserved';

/** `productNames` adds the configured brand, which this module cannot know. */
export function subdomainProblem(
  value: string,
  productNames: readonly string[] = [],
): SubdomainProblem | null {
  // Double hyphens are refused to keep punycode look-alikes (xn--) out.
  if (!FORMAT.test(value) || value.includes('--')) return 'subdomain_format';
  const squash = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, '');
  const own = productNames.map(squash).filter(Boolean);
  if (RESERVED_SUBDOMAINS.has(value) || own.includes(squash(value))) return 'subdomain_reserved';
  return null;
}
