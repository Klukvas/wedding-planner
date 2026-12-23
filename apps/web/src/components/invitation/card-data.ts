import 'server-only';
import type { Locale } from '@wp/config/locales';
import { getTranslations } from 'next-intl/server';
import type { CardData } from '@/templates/types';
import { cardModel, type CardSource } from './card-model';
import type { Translate } from './translator';

export async function invitationTranslator(locale: Locale): Promise<Translate> {
  return (await getTranslations({ locale, namespace: 'invitation' })) as unknown as Translate;
}

export async function siteTranslator(locale: Locale): Promise<Translate> {
  return (await getTranslations({ locale, namespace: 'site' })) as unknown as Translate;
}

export async function buildCardData(source: Omit<CardSource, 't'>): Promise<CardData> {
  return cardModel({ ...source, t: await invitationTranslator(source.locale) });
}
