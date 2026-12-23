/**
 * A small built-in table for the two launch markets. It only suggests a timezone and a currency;
 * the couple can always change both.
 */
export type Country = 'UA' | 'PL';

export interface City {
  country: Country;
  uk: string;
  pl: string;
  en: string;
}

const city = (country: Country, uk: string, pl: string, en: string): City => ({
  country,
  uk,
  pl,
  en,
});

export const CITIES: readonly City[] = [
  city('UA', 'Київ', 'Kijów', 'Kyiv'),
  city('UA', 'Львів', 'Lwów', 'Lviv'),
  city('UA', 'Одеса', 'Odessa', 'Odesa'),
  city('UA', 'Харків', 'Charków', 'Kharkiv'),
  city('UA', 'Дніпро', 'Dniepr', 'Dnipro'),
  city('UA', 'Запоріжжя', 'Zaporoże', 'Zaporizhzhia'),
  city('UA', 'Вінниця', 'Winnica', 'Vinnytsia'),
  city('UA', 'Івано-Франківськ', 'Iwano-Frankiwsk', 'Ivano-Frankivsk'),
  city('UA', 'Тернопіль', 'Tarnopol', 'Ternopil'),
  city('UA', 'Луцьк', 'Łuck', 'Lutsk'),
  city('UA', 'Рівне', 'Równe', 'Rivne'),
  city('UA', 'Ужгород', 'Użhorod', 'Uzhhorod'),
  city('UA', 'Чернівці', 'Czerniowce', 'Chernivtsi'),
  city('UA', 'Хмельницький', 'Chmielnicki', 'Khmelnytskyi'),
  city('UA', 'Житомир', 'Żytomierz', 'Zhytomyr'),
  city('UA', 'Черкаси', 'Czerkasy', 'Cherkasy'),
  city('UA', 'Полтава', 'Połtawa', 'Poltava'),
  city('UA', 'Чернігів', 'Czernihów', 'Chernihiv'),
  city('UA', 'Суми', 'Sumy', 'Sumy'),
  city('UA', 'Миколаїв', 'Mikołajów', 'Mykolaiv'),
  city('UA', 'Кропивницький', 'Kropywnycki', 'Kropyvnytskyi'),
  city('PL', 'Варшава', 'Warszawa', 'Warsaw'),
  city('PL', 'Краків', 'Kraków', 'Krakow'),
  city('PL', 'Вроцлав', 'Wrocław', 'Wroclaw'),
  city('PL', 'Гданськ', 'Gdańsk', 'Gdansk'),
  city('PL', 'Познань', 'Poznań', 'Poznan'),
  city('PL', 'Лодзь', 'Łódź', 'Lodz'),
  city('PL', 'Щецин', 'Szczecin', 'Szczecin'),
  city('PL', 'Люблін', 'Lublin', 'Lublin'),
  city('PL', 'Катовиці', 'Katowice', 'Katowice'),
  city('PL', 'Білосток', 'Białystok', 'Bialystok'),
  city('PL', 'Ряшів', 'Rzeszów', 'Rzeszow'),
  city('PL', 'Бидгощ', 'Bydgoszcz', 'Bydgoszcz'),
  city('PL', 'Торунь', 'Toruń', 'Torun'),
  city('PL', 'Закопане', 'Zakopane', 'Zakopane'),
];

export const COUNTRY_DEFAULTS = {
  UA: { timezone: 'Europe/Kyiv', currency: 'UAH' },
  PL: { timezone: 'Europe/Warsaw', currency: 'PLN' },
} as const;

export interface CitySuggestion {
  timezone: string;
  currency: 'UAH' | 'PLN';
  country: Country;
  /** False when the city is not in the table and the values come from the language. */
  known: boolean;
}

const key = (value: string) => value.trim().toLocaleLowerCase('uk');

export function suggestForCity(name: string, locale: string = 'uk'): CitySuggestion {
  const wanted = key(name);
  const found = CITIES.find((c) => [c.uk, c.pl, c.en].some((n) => key(n) === wanted));
  const country = found?.country ?? (locale === 'pl' ? 'PL' : 'UA');
  return { ...COUNTRY_DEFAULTS[country], country, known: Boolean(found) };
}

/** Which national phone format to assume. */
export const countryForTimezone = (timezone: string): Country =>
  timezone === 'Europe/Warsaw' ? 'PL' : 'UA';
