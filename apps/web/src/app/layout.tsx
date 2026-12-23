import { getBrand } from '@wp/config/brand';
import type { Metadata, Viewport } from 'next';
import { headers } from 'next/headers';
import { getLocale } from 'next-intl/server';
import type { ReactNode } from 'react';
import { NonceProvider } from '@/components/ui/nonce';
import { ClientMessages } from '@/i18n/client-messages';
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
  themeColor: '#f4f0e7',
};

export default async function RootLayout({ children }: { children: ReactNode }) {
  const nonce = (await headers()).get('x-nonce') ?? undefined;
  return (
    <html lang={await getLocale()}>
      <body>
        <NonceProvider nonce={nonce}>
          <ClientMessages>{children}</ClientMessages>
        </NonceProvider>
      </body>
    </html>
  );
}
