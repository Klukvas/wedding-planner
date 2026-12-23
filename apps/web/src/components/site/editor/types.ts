import type { Locale } from '@wp/config/locales';
import type { Translate } from '@/components/invitation/translator';
import type { SiteDraft } from './use-site-draft';

export interface PanelProps {
  weddingId: string;
  draft: SiteDraft;
  /** The language being edited and previewed. */
  locale: Locale;
  /** Guest-facing dictionaries of that language, for miniatures and placeholders. */
  t: Translate;
  st: Translate;
}
