import { getBrand } from '@wp/config/brand';
import type { Metadata, Viewport } from 'next';
import { headers } from 'next/headers';
import { getLocale } from 'next-intl/server';
import type { ReactNode } from 'react';
import { NonceProvider } from '@/components/ui/nonce';
import { ClientMessages } from '@/i18n/client-messages';
import { reportMark } from '@/lib/reporting/enabled';
import '@/styles/fonts/cabinet.css';
import './globals.css';

export function generateMetadata(): Metadata {
  const { name } = getBrand();
  return { title: { default: name, template: `%s · ${name}` } };
}

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  // Lets the tab bar and sheets reach the screen edge and pad by the safe area themselves.
  viewportFit: 'cover',
  // The cabinet ground (--color-bg); metadata cannot read a CSS variable.
  themeColor: '#eaf1f5',
};

export default async function RootLayout({ children }: { children: ReactNode }) {
  const nonce = (await headers()).get('x-nonce') ?? undefined;
  return (
    // Read per request (the layout is dynamic), so a prebuilt image reports once a DSN is set.
    <html lang={await getLocale()} {...reportMark(process.env.SENTRY_DSN)}>
      <body>
        <NonceProvider nonce={nonce}>
          <ClientMessages>{children}</ClientMessages>
        </NonceProvider>
      </body>
    </html>
  );
}
