/**
 * Stand-in for the text generator: recognises a few moods in three languages and answers with
 * hand-picked colourways and wording, the same answer for the same request.
 */
import type { Locale } from '@wp/config/locales';
import type { FakeResponder } from '../../providers/llm/fake.js';
import type { DesignOutput } from './design.js';

interface Family {
  match: RegExp;
  title: Record<Locale, string>;
  /** Paper, page behind it, ink, muted ink, accent, rule. */
  light: [string, string, string, string, string, string];
  dark: [string, string, string, string, string, string];
  intro: Record<Locale, string>;
  lead: Record<Locale, string>;
  ornament: Record<Locale, string>;
}

const say = (uk: string, pl: string, en: string): Record<Locale, string> => ({ uk, pl, en });

const FAMILIES: Family[] = [
  {
    match: /мор|океан|узбереж|morz|sea|coast|ocean|beach|пляж|plaż|błękit|блакит|blue|син|niebie/i,
    title: say('Морська сіль', 'Morska sól', 'Sea salt'),
    light: ['#f7f6f1', '#e3e8e8', '#14272f', '#3b4e57', '#1d5c74', '#a9bcc2'],
    dark: ['#10303d', '#10303d', '#eef1ea', '#c3d0d0', '#e6cfa0', '#55747c'],
    intro: say(
      'Там, де вода тиха,\nми скажемо одне одному «так»',
      'Tam, gdzie woda jest cicha,\npowiemy sobie „tak”',
      'Where the water is quiet,\nwe will say our vows',
    ),
    lead: say(
      'Приїздіть із легким настроєм. Решту зробить вітер з моря.',
      'Przyjedźcie z lekkim sercem. Resztę zrobi wiatr od morza.',
      'Come with a light heart. The sea breeze will do the rest.',
    ),
    ornament: say(
      'гілка солонця і дві мушлі',
      'gałązka mikołajka i dwie muszle',
      'sea holly with two shells',
    ),
  },
  {
    match: /сад|зелен|ліс|трав|ogr[oó]d|zielo|las|garden|green|forest|olive|олив|botanic/i,
    title: say('Старий сад', 'Stary ogród', 'Old garden'),
    light: ['#faf7ee', '#e5e5d6', '#1f271c', '#454f3f', '#486034', '#b3b899'],
    dark: ['#1c2e22', '#1c2e22', '#eeead7', '#c6c9b3', '#d9ce8c', '#61775c'],
    intro: say(
      'Серед зелені й близьких людей\nми стаємо родиною',
      'Wśród zieleni i bliskich\nzostajemy rodziną',
      'Among green leaves and dear faces\nwe become a family',
    ),
    lead: say(
      'Накриємо столи під деревами і залишимося там до вечора.',
      'Nakryjemy stoły pod drzewami i zostaniemy tam do wieczora.',
      'We will set the tables under the trees and stay until dusk.',
    ),
    ornament: say('букет трав і папороті', 'bukiet ziół i paproci', 'a posy of herbs and fern'),
  },
  {
    match: /лаванд|фіолет|бузок|lawend|fiolet|bzu|lavender|lilac|purple|violet|provence|прованс/i,
    title: say('Бузкові сутінки', 'Liliowy zmierzch', 'Lilac dusk'),
    light: ['#f8f5f4', '#e6e0e6', '#261f2b', '#4a4150', '#634a7c', '#bdb0c4'],
    dark: ['#2b2036', '#2b2036', '#f1e9ea', '#cfc2d0', '#e1c79a', '#6f5e7b'],
    intro: say(
      'Коли зацвіте бузок,\nзапрошуємо вас на наше весілля',
      'Gdy zakwitnie bez,\nzapraszamy na nasze wesele',
      'When the lilac blooms,\njoin us for our wedding',
    ),
    lead: say(
      'Довгий теплий вечір, музика і всі, кого ми любимо.',
      'Długi ciepły wieczór, muzyka i wszyscy, których kochamy.',
      'A long warm evening, music and everyone we love.',
    ),
    ornament: say(
      'пучок лаванди зі стрічкою',
      'pęk lawendy ze wstążką',
      'a tied bunch of lavender',
    ),
  },
  {
    match: /осін|осен|jesie|autumn|fall|теракот|terakot|terracotta|рустик|rustic|boho|бохо|дерев/i,
    title: say('Осіннє тепло', 'Jesienne ciepło', 'Autumn warmth'),
    light: ['#faf3e8', '#ecdfcd', '#2f2018', '#55443a', '#974523', '#cbab8c'],
    dark: ['#4a2417', '#4a2417', '#f6e9d8', '#dcc5b1', '#edc27e', '#8d5c44'],
    intro: say(
      'Коли все довкола стає золотим,\nми хочемо бути поруч із вами',
      'Gdy wszystko wokół złotnieje,\nchcemy być blisko was',
      'As everything turns to gold,\nwe want you beside us',
    ),
    lead: say(
      'Буде тепле світло, частування і багато обіймів.',
      'Będzie ciepłe światło, dobre jedzenie i dużo uścisków.',
      'Warm light, good food and plenty of embraces.',
    ),
    ornament: say(
      'сухоцвіти й колоски',
      'suszone kwiaty i kłosy',
      'dried flowers and ears of wheat',
    ),
  },
  {
    match: /троянд|рожев|піон|романт|r[oó][zż]|piwon|romant|rose|pink|peony|blush/i,
    title: say('Півонії', 'Piwonie', 'Peonies'),
    light: ['#fbf4f1', '#f0e2de', '#2e1e22', '#544046', '#94405a', '#d3b4b4'],
    dark: ['#3b1a27', '#3b1a27', '#f8e9e6', '#dfc3c4', '#f0bd9f', '#85586a'],
    intro: say(
      'З ніжністю і хвилюванням\nзапрошуємо вас на наше весілля',
      'Z czułością i wzruszeniem\nzapraszamy na nasz ślub',
      'With tenderness and joy\nwe invite you to our wedding',
    ),
    lead: say(
      'Нам дуже хочеться розділити цей день саме з вами.',
      'Bardzo chcemy dzielić ten dzień właśnie z wami.',
      'We would love to share this day with you.',
    ),
    ornament: say('три півонії', 'trzy piwonie', 'three peonies'),
  },
  {
    match: /класи|елегант|стриман|klasy|elegan|classic|minimal|мінімал|black|чорн|czar/i,
    title: say('Чиста класика', 'Czysta klasyka', 'Pure classic'),
    light: ['#faf8f3', '#e9e5da', '#1c1b18', '#45423b', '#6b5828', '#c2bba8'],
    dark: ['#1b1b19', '#1b1b19', '#f0ece1', '#c5c0b3', '#d3b877', '#5c584e'],
    intro: say(
      'Маємо честь запросити вас\nна церемонію нашого одруження',
      'Mamy zaszczyt zaprosić was\nna ceremonię naszych zaślubin',
      'We request the honour of your presence\nat our marriage',
    ),
    lead: say(
      'Церемонія, вечеря і танці. Усе, як ми мріяли.',
      'Ceremonia, kolacja i tańce. Tak, jak marzyliśmy.',
      'A ceremony, a dinner and dancing, just as we dreamed.',
    ),
    ornament: say('лаврова гілка', 'gałązka laurowa', 'a laurel sprig'),
  },
];

export const fakeDesign: FakeResponder = ({ prompt }, seed): DesignOutput => {
  const input = JSON.parse(prompt) as {
    mood: string;
    locale: Locale;
    paperTone: 'light' | 'dark';
    fontPairs: { id: number }[];
  };
  const matched = FAMILIES.filter((family) => family.match.test(input.mood));
  const offset = seed % FAMILIES.length;
  const rest = [...FAMILIES.slice(offset), ...FAMILIES.slice(0, offset)];
  const chosen = [...new Set([...matched, ...rest])].slice(0, 3);
  return {
    proposals: chosen.map((family, index) => {
      const [paper, bg, ink, inkMuted, accent, rule] = family[input.paperTone];
      return {
        title: family.title[input.locale],
        palette: { bg, paper, ink, inkMuted, accent, rule },
        fontPair: input.fontPairs[(seed + index) % input.fontPairs.length]!.id,
        intro: family.intro[input.locale],
        lead: family.lead[input.locale],
        ornament: family.ornament[input.locale],
      };
    }),
  };
};
