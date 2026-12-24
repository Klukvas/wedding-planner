// Synthetic data for the mockups. No real people, places or figures.
export const rng = (seed) => () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;

export const wedding = {
  bride: 'Соломія',
  groom: 'Данило',
  brand: 'Wedding Planner',
  date: '12 червня 2027',
  weekday: 'субота',
  city: 'Львів',
  venue: 'Садиба «Липовий двір»',
  deadline: '1 травня',
};

export const events = [
  { name: 'Церемонія', time: '15:00', place: 'Капличка в саду садиби', note: 'просимо прийти о 14:40' },
  { name: 'Вечеря', time: '17:00', place: 'Велика зала садиби', note: 'вечірнє вбрання у теплих тонах' },
  { name: 'Другий день', time: '13:00', place: 'Альтанка біля ставу', note: 'просто й зручно' },
];

// s: 'yes' | 'no' | 'wait' | 'none' (not invited)
export const households = [
  { name: 'Ковальчуки', group: 'Родина нареченої', link: 'Відповіли', people: [
    ['Олена Ковальчук', '', 'yes', 'yes', 'yes', 'Судак', 4], ['Ігор Ковальчук', '', 'yes', 'yes', 'yes', 'Качка', 4],
    ['Марко', '4–12', 'yes', 'yes', 'no', 'Дитяче меню', 4], ['Злата', '0–3', 'yes', 'yes', 'no', 'Дитяче меню', 4]] },
  { name: 'Мельники', group: 'Родина нареченого', link: 'Відповіли', people: [
    ['Богдан Мельник', '', 'yes', 'yes', 'wait', 'Качка', 7], ['Ярина Мельник', '', 'yes', 'yes', 'wait', 'Лазанія', 7]] },
  { name: 'Остап Гнатюк', group: 'Свідки', link: 'Відповіли', people: [
    ['Остап Гнатюк', '', 'yes', 'yes', 'yes', 'Качка', 'Президія'], ['Дарина Савчук', '+1', 'yes', 'yes', 'yes', 'Судак', 'Президія']] },
  { name: 'Шевченки', group: 'Друзі', link: 'Відкрили', people: [
    ['Тарас Шевченко-Левицький', '', 'wait', 'wait', 'wait', '', null], ['Уляна Шевченко-Левицька', '', 'wait', 'wait', 'wait', '', null]] },
  { name: 'Анна і Юрій Бойки', group: 'Колеги', link: 'Відповіли', people: [
    ['Анна Бойко', '', 'no', 'yes', 'none', 'Лазанія', 12], ['Юрій Бойко', '', 'no', 'no', 'none', '', 12]] },
  { name: 'Бабуся Марія', group: 'Родина нареченої', link: 'Не надіслано', people: [
    ['Марія Андріївна Кравець', '', 'wait', 'wait', 'none', '', null]] },
];
