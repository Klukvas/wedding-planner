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
  const name = env.BRAND_NAME || 'Mirtelia';
  const domain = env.BRAND_DOMAIN || 'localhost';
  const supportEmail = env.SUPPORT_EMAIL || `support@${domain}`;
  // A bare address gets the brand name in front, so the sender always follows BRAND_NAME;
  // a sender that names itself is kept as written.
  const mailFrom = env.MAIL_FROM || `no-reply@${domain}`;
  return {
    name,
    domain,
    supportEmail,
    mailFrom: mailFrom.includes('<') ? mailFrom : `${name} <${mailFrom}>`,
    tagline: {
      uk: env.BRAND_TAGLINE_UK || 'Весільні запрошення, гості та розсадка в одному місці',
      pl: env.BRAND_TAGLINE_PL || 'Zaproszenia ślubne, goście i plan stołów w jednym miejscu',
      en: env.BRAND_TAGLINE_EN || 'Wedding invitations, guests and seating in one place',
    },
  };
}
