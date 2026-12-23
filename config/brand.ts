import type { Locale } from './locales.js';

export interface Brand {
  name: string;
  /** Public domain used in copy and for studio subdomains; links are built from WEB_ORIGIN. */
  domain: string;
  supportEmail: string;
  mailFrom: string;
  tagline: Record<Locale, string>;
}

type Env = Record<string, string | undefined>;

// The only place in the repository where brand texts have literal defaults.
export function getBrand(env: Env = process.env): Brand {
  const name = env.BRAND_NAME || 'Wedding Planner';
  const domain = env.BRAND_DOMAIN || 'localhost';
  const supportEmail = env.SUPPORT_EMAIL || `support@${domain}`;
  return {
    name,
    domain,
    supportEmail,
    mailFrom: env.MAIL_FROM || `${name} <no-reply@${domain}>`,
    tagline: {
      uk: env.BRAND_TAGLINE_UK || 'Весільні запрошення, гості та розсадка в одному місці',
      pl: env.BRAND_TAGLINE_PL || 'Zaproszenia ślubne, goście i plan stołów w jednym miejscu',
      en: env.BRAND_TAGLINE_EN || 'Wedding invitations, guests and seating in one place',
    },
  };
}
