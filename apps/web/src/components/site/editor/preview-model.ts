import type { Locale } from '@wp/config/locales';
import type { GuestSiteDto, SiteEditorDto } from '@wp/core/contracts/site';
import { brandedSite } from '@wp/core/site/brand';
import { cardModel } from '@/components/invitation/card-model';
import type { Translate } from '@/components/invitation/translator';
import type { CardData } from '@/templates/types';

/** The guest's view of the editor state, with every section as if already published. */
export function previewSite(view: SiteEditorDto): GuestSiteDto {
  const site: GuestSiteDto = {
    templateKey: view.templateKey,
    tokens: view.tokens,
    content: view.content,
    published: true,
    sections: view.sections,
    dressColors: view.dressColors,
    media: view.media,
    photoAlbumUrl: view.photoAlbumUrl,
    gift: view.gift,
    envelope: view.envelopeEnabled,
    watermark: view.watermark,
  };
  return brandedSite(site, view.brand ?? null);
}

export function previewCard(view: SiteEditorDto, locale: Locale, t: Translate): CardData {
  return cardModel({
    locale,
    fallback: view.wedding.defaultLocale,
    wedding: view.wedding,
    events: view.events,
    content: view.content,
    addressees: view.sampleGuests,
    media: view.media,
    t,
  });
}
