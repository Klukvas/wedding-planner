import type { Translate } from '@/components/invitation/translator';

/** Words the interactive parts of the site need; client components get them as plain data. */
export interface SectionLabels {
  close: string;
  previous: string;
  next: string;
  viewer: string;
  copy: string;
  copied: string;
  copyFailed: string;
}

export const sectionLabels = (t: Translate): SectionLabels => ({
  close: t('gallery.close'),
  previous: t('gallery.previous'),
  next: t('gallery.next'),
  viewer: t('gallery.viewer'),
  copy: t('gift.copy'),
  copied: t('gift.copied'),
  copyFailed: t('gift.copyFailed'),
});
