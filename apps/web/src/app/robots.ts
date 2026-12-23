import { webOrigin } from '@wp/config/runtime';
import type { MetadataRoute } from 'next';

export const dynamic = 'force-dynamic';

export default function robots(): MetadataRoute.Robots {
  return {
    rules: {
      userAgent: '*',
      allow: '/',
      // Guest links are not listed here on purpose: they answer `noindex` themselves, and a
      // disallow would stop messengers from drawing their previews.
      disallow: ['/app/', '/studio/', '/api/', '/dev/'],
    },
    sitemap: `${webOrigin()}/sitemap.xml`,
  };
}
