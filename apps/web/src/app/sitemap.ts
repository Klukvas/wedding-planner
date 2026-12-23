import { LOCALES } from '@wp/config/locales';
import { webOrigin } from '@wp/config/runtime';
import type { MetadataRoute } from 'next';
import { languagePaths, pagePath, PUBLIC_PAGES, type PublicPage } from '@/components/landing/site';

// The address comes from the environment at run time, so one build serves any of them.
export const dynamic = 'force-dynamic';

export default function sitemap(): MetadataRoute.Sitemap {
  const origin = webOrigin();
  return (Object.keys(PUBLIC_PAGES) as PublicPage[]).flatMap((page) => {
    const languages = Object.fromEntries(
      Object.entries(languagePaths(page)).map(([language, path]) => [language, `${origin}${path}`]),
    );
    return LOCALES.map((locale) => ({
      url: `${origin}${pagePath(locale, page)}`,
      alternates: { languages },
    }));
  });
}
