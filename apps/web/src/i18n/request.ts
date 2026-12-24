import { DEFAULT_LOCALE, isLocale } from '@wp/config/locales';
import { headers } from 'next/headers';
import { getRequestConfig } from 'next-intl/server';
import { LOCALE_HEADER } from './locale';
import { loadMessages } from './messages';

// `locale` is set when code asks for a specific language, e.g. a guest page or a preview.
export default getRequestConfig(async ({ locale: explicit }) => {
  const requested = explicit ?? (await headers()).get(LOCALE_HEADER);
  const locale = isLocale(requested) ? requested : DEFAULT_LOCALE;
  return { locale, messages: await loadMessages(locale), timeZone: 'UTC' };
});
