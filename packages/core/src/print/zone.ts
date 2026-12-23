/**
 * The name of a wedding's time zone as people say it. "GMT+3" alone does not tell a vendor
 * whose clock is meant, and the platform's own zone names speak of regions, not cities.
 */
import type { Locale } from '@wp/config/locales';

const CITIES: Record<string, readonly [uk: string, pl: string, en: string]> = {
  'Europe/Kyiv': ['Київ', 'Kijów', 'Kyiv'],
  'Europe/Kiev': ['Київ', 'Kijów', 'Kyiv'],
  'Europe/Warsaw': ['Варшава', 'Warszawa', 'Warsaw'],
  'Europe/London': ['Лондон', 'Londyn', 'London'],
  'Europe/Dublin': ['Дублін', 'Dublin', 'Dublin'],
  'Europe/Lisbon': ['Лісабон', 'Lizbona', 'Lisbon'],
  'Europe/Madrid': ['Мадрид', 'Madryt', 'Madrid'],
  'Europe/Paris': ['Париж', 'Paryż', 'Paris'],
  'Europe/Brussels': ['Брюссель', 'Bruksela', 'Brussels'],
  'Europe/Amsterdam': ['Амстердам', 'Amsterdam', 'Amsterdam'],
  'Europe/Berlin': ['Берлін', 'Berlin', 'Berlin'],
  'Europe/Zurich': ['Цюрих', 'Zurych', 'Zurich'],
  'Europe/Rome': ['Рим', 'Rzym', 'Rome'],
  'Europe/Vienna': ['Відень', 'Wiedeń', 'Vienna'],
  'Europe/Prague': ['Прага', 'Praga', 'Prague'],
  'Europe/Bratislava': ['Братислава', 'Bratysława', 'Bratislava'],
  'Europe/Budapest': ['Будапешт', 'Budapeszt', 'Budapest'],
  'Europe/Copenhagen': ['Копенгаген', 'Kopenhaga', 'Copenhagen'],
  'Europe/Stockholm': ['Стокгольм', 'Sztokholm', 'Stockholm'],
  'Europe/Oslo': ['Осло', 'Oslo', 'Oslo'],
  'Europe/Helsinki': ['Гельсінкі', 'Helsinki', 'Helsinki'],
  'Europe/Tallinn': ['Таллінн', 'Tallinn', 'Tallinn'],
  'Europe/Riga': ['Рига', 'Ryga', 'Riga'],
  'Europe/Vilnius': ['Вільнюс', 'Wilno', 'Vilnius'],
  'Europe/Chisinau': ['Кишинів', 'Kiszyniów', 'Chisinau'],
  'Europe/Bucharest': ['Бухарест', 'Bukareszt', 'Bucharest'],
  'Europe/Sofia': ['Софія', 'Sofia', 'Sofia'],
  'Europe/Athens': ['Афіни', 'Ateny', 'Athens'],
  'Europe/Istanbul': ['Стамбул', 'Stambuł', 'Istanbul'],
  'Asia/Tbilisi': ['Тбілісі', 'Tbilisi', 'Tbilisi'],
  'Asia/Dubai': ['Дубай', 'Dubaj', 'Dubai'],
  'America/Toronto': ['Торонто', 'Toronto', 'Toronto'],
  'America/New_York': ['Нью-Йорк', 'Nowy Jork', 'New York'],
  'America/Chicago': ['Чикаго', 'Chicago', 'Chicago'],
  'America/Los_Angeles': ['Лос-Анджелес', 'Los Angeles', 'Los Angeles'],
};

const ORDER: Record<Locale, 0 | 1 | 2> = { uk: 0, pl: 1, en: 2 };

/** Falls back to the city part of the zone id, which is the English name. */
export const zoneCity = (timezone: string, locale: Locale): string =>
  CITIES[timezone]?.[ORDER[locale]] ?? timezone.split('/').at(-1)!.replaceAll('_', ' ');

/** "Київ, GMT+3" */
export const zoneCaption = (timezone: string, locale: Locale, offsetLabel: string): string =>
  `${zoneCity(timezone, locale)}, ${offsetLabel}`;
