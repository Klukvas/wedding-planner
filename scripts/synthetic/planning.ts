/** Budget, vendors, payments and the day plan of the demo wedding. */
import { DEFAULT_CATEGORIES } from '@wp/core/budget';
import { contactPhone } from '@wp/core/timeline';
import { toDbDate } from '@wp/core/time';
import type { Prisma } from '@wp/db';

/** Category index, title, planned and actual in whole units, vendor key. */
const ITEMS: [number, string, number, number | null, string?][] = [
  [0, 'Оренда садиби на два дні', 45000, 45000, 'venue'],
  [1, 'Банкет на 120 гостей', 216000, null, 'venue'],
  [1, 'Напої та бар', 38000, 41500],
  [2, 'Триярусний торт і солодкий стіл', 18500, 19200, 'cake'],
  [3, 'Фотограф, повний день', 36000, 36000, 'photo'],
  [3, 'Відеозйомка та монтаж', 28000, null],
  [4, 'Гурт і ведучий', 52000, null, 'music'],
  [5, 'Арка, столи та букет нареченої', 42000, 44800, 'flowers'],
  [6, 'Сукня та фата', 34000, 33500],
  [7, 'Костюм і взуття', 17000, 15900],
  [8, 'Обручки', 24000, 22800],
  [9, 'Запрошення та картки столів', 4200, 3600],
  [10, 'Автобус для гостей', 9800, null],
];

interface SeedVendor {
  key: string;
  name: string;
  service: string;
  contactName: string;
  phone: string;
  total: number;
  /** Amount, due date, date it was paid. */
  payments: [number, string, string?][];
}

const VENDORS: SeedVendor[] = [
  {
    key: 'venue',
    name: 'Садиба «Яблуневий сад»',
    service: 'Зала та кухня',
    contactName: 'Оксана Мельник',
    phone: '+380 67 000 11 22',
    total: 261000,
    payments: [
      [60000, '2027-01-15', '2027-01-12'],
      [100000, '2027-05-20'],
      [101000, '2027-06-17'],
    ],
  },
  {
    key: 'photo',
    name: 'Андрій Лисенко',
    service: 'Фотозйомка',
    contactName: 'Андрій Лисенко',
    phone: '+380 50 000 33 44',
    total: 36000,
    payments: [
      [12000, '2027-02-01', '2027-02-01'],
      [24000, '2027-06-19'],
    ],
  },
  {
    key: 'music',
    name: 'Гурт «Вечірниці»',
    service: 'Жива музика та ведучий',
    contactName: 'Ігор Савчук',
    phone: '+380 63 000 55 66',
    total: 52000,
    payments: [[15000, '2027-04-01']],
  },
  {
    key: 'flowers',
    name: 'Майстерня «Півонія»',
    service: 'Флористика',
    contactName: 'Надія Романюк',
    phone: '+380 97 000 77 88',
    total: 44800,
    payments: [[20000, '2027-05-01']],
  },
  {
    key: 'cake',
    name: 'Кондитерська «Медунка»',
    service: 'Торт і солодкий стіл',
    contactName: 'Ліля Гаврилюк',
    phone: '+380 68 000 99 00',
    total: 19200,
    payments: [[9600, '2027-06-05']],
  },
];

/** Event key, time, day offset, minutes, title, location, responsible. */
const DAY: [string, string, number, number | null, string, string?, string?][] = [
  ['ceremony', '09:00', 0, 180, 'Збори нареченої та нареченого', 'Дім батьків', 'Ірина'],
  ['ceremony', '12:30', 0, 60, 'Перша зустріч і фотосесія', 'Стрийський парк', 'Андрій, фотограф'],
  ['ceremony', '14:00', 0, 45, 'Церемонія', 'Ратуша', 'Марта, координаторка'],
  ['ceremony', '14:45', 0, 30, 'Привітання гостей і спільне фото', 'Площа Ринок'],
  ['banquet', '16:00', 0, 45, 'Зустріч гостей і келих ігристого', 'Тераса', 'Садиба'],
  ['banquet', '16:45', 0, 15, 'Вихід пари', 'Зала', 'Ігор, ведучий'],
  ['banquet', '17:00', 0, 60, 'Перша гаряча страва', 'Зала', 'Кухня'],
  ['banquet', '18:30', 0, 20, 'Перший танець', 'Танцмайданчик', 'Гурт «Вечірниці»'],
  ['banquet', '21:30', 0, 30, 'Торт', 'Тераса', 'Кондитерська «Медунка»'],
  ['banquet', '22:30', 0, 30, 'Кидання букета', 'Танцмайданчик', 'Ігор, ведучий'],
  ['afterparty', '23:30', 0, 120, 'Танці на терасі', 'Тераса над рікою', 'Гурт «Вечірниці»'],
  ['afterparty', '01:30', 1, null, 'Останній автобус для гостей', 'Біля воріт', 'Ірина'],
];

const minor = (whole: number) => whole * 100;

export async function writePlanning(
  db: Prisma.TransactionClient,
  weddingId: string,
): Promise<void> {
  const category = (index: number) => `${weddingId}-cat${index}`;
  const vendor = (key: string) => `${weddingId}-vendor-${key}`;
  await db.budgetCategory.createMany({
    data: DEFAULT_CATEGORIES.uk.map((name, sortOrder) => ({
      id: category(sortOrder),
      weddingId,
      name,
      sortOrder,
    })),
  });
  await db.vendor.createMany({
    data: VENDORS.map((v) => ({
      id: vendor(v.key),
      weddingId,
      name: v.name,
      service: v.service,
      contactName: v.contactName,
      phone: v.phone,
      totalMinor: minor(v.total),
    })),
  });
  await db.vendorPayment.createMany({
    data: VENDORS.flatMap((v) =>
      v.payments.map(([amount, dueDate, paidOn]) => ({
        weddingId,
        vendorId: vendor(v.key),
        amountMinor: minor(amount),
        dueDate: toDbDate(dueDate),
        paidOn: paidOn ? toDbDate(paidOn) : null,
        status: paidOn ? ('paid' as const) : ('planned' as const),
      })),
    ),
  });
  await db.budgetItem.createMany({
    data: ITEMS.map(([index, title, planned, actual, key], sortOrder) => ({
      weddingId,
      categoryId: category(index),
      vendorId: key ? vendor(key) : null,
      title,
      plannedMinor: minor(planned),
      actualMinor: actual === null ? null : minor(actual),
      sortOrder,
    })),
  });
  const coordinator = await db.dayContact.create({
    data: {
      weddingId,
      role: 'coordinator',
      name: 'Марта',
      phoneE164: '+380000000101',
      arrivalTime: '12:00',
      callFor: 'Зміни у розкладі',
    },
  });
  const photo = VENDORS.find((v) => v.key === 'photo')!;
  const photoPhone = contactPhone(photo.phone, 'Europe/Kyiv');
  const photographer = await db.dayContact.create({
    data: {
      weddingId,
      role: 'photographer',
      vendorId: vendor(photo.key),
      name: photo.contactName,
      eventId: `${weddingId}-ceremony`,
      arrivalTime: '12:15',
      sortOrder: 1,
      sourcePhone: photoPhone,
      phoneE164: photoPhone,
    },
  });
  const guest = await db.guest.findFirst({
    where: { weddingId, ageGroup: 'adult', household: { phoneE164: { not: null } } },
    orderBy: { id: 'asc' },
    include: { household: { select: { phoneE164: true } } },
  });
  if (guest) {
    await db.dayContact.create({
      data: {
        weddingId,
        guestId: guest.id,
        name: `${guest.firstName} ${guest.lastName}`.trim(),
        phoneE164: guest.household.phoneE164,
        role: 'witness',
        sortOrder: 2,
      },
    });
  }
  const responsibleIds = new Map([
    ['12:30', photographer.id],
    ['14:00', coordinator.id],
  ]);
  await db.timelineItem.createMany({
    data: DAY.map(
      ([event, startTime, dayOffset, durationMin, title, location, responsible], sortOrder) => ({
        weddingId,
        eventId: `${weddingId}-${event}`,
        startTime,
        dayOffset,
        durationMin,
        title,
        location: location ?? null,
        responsible: responsible ?? null,
        responsibleContactId: responsibleIds.get(startTime),
        sortOrder,
      }),
    ),
  });
}
