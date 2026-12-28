/** What a wedding or an account holds, as JSON, CSV and the stored files themselves. */
import { csvLine } from '@wp/core/guests/export';
import type { DbClient } from '@wp/db';
import type { Logger } from '../../common/logger.js';
import type { StorageProvider } from '../../providers/storage/storage.js';
import { visibleContacts } from '../timeline/contact-view.js';
import type { ZipEntry } from './zip.js';

type Row = Record<string, unknown>;

const cell = (value: unknown): string => {
  if (value === null || value === undefined) return '';
  if (value instanceof Date) return value.toISOString();
  return typeof value === 'object' ? JSON.stringify(value) : String(value);
};

export function toCsv(rows: readonly Row[]): Buffer {
  const columns = [...new Set(rows.flatMap((row) => Object.keys(row)))];
  if (columns.length === 0) return Buffer.alloc(0);
  const lines = rows.map((row) => csvLine(columns.map((column) => cell(row[column]))));
  // The byte order mark keeps Cyrillic and Polish letters readable in spreadsheet programs.
  return Buffer.from(`\uFEFF${csvLine(columns)}${lines.join('')}`, 'utf8');
}

const json = (value: unknown): Buffer => Buffer.from(JSON.stringify(value, null, 2), 'utf8');

/** Secrets that open pages are not data about anyone and stay out of exports. */
const HIDDEN = { tokenHash: true } as const;

export interface WeddingData {
  containsDietary: boolean;
  tables: Record<string, Row[]>;
  files: { id: string; storageKey: string }[];
}

export async function weddingData(
  db: DbClient,
  weddingId: string,
  options: { payments: boolean },
): Promise<WeddingData> {
  const where = { weddingId };
  const byAge = { orderBy: { createdAt: 'asc' as const } };
  const tables: Record<string, Row[]> = {
    wedding: await db.wedding.findMany({ where: { id: weddingId }, omit: { finderSlug: true } }),
    members: await db.weddingMember.findMany({
      where,
      include: { user: { select: { name: true, email: true } } },
    }),
    events: await db.event.findMany({ where, ...byAge }),
    menuOptions: await db.menuOption.findMany({ where }),
    households: await db.household.findMany({ where, ...byAge }),
    eventInvites: await db.householdEventInvite.findMany({ where: { household: where } }),
    guests: await db.guest.findMany({ where, ...byAge }),
    responses: await db.eventResponse.findMany({ where }),
    dietaryNotes: await db.dietaryNote.findMany({ where }),
    messages: await db.householdMessage.findMany({ where, ...byAge }),
    responseHistory: await db.responseRevision.findMany({ where, orderBy: { seq: 'asc' } }),
    invitationLinks: await db.inviteToken.findMany({ where, omit: HIDDEN }),
    deliveries: await db.deliveryLog.findMany({ where }),
    floorPlans: await db.floorPlan.findMany({ where }),
    floorElements: await db.floorElement.findMany({ where }),
    seats: await db.seatAssignment.findMany({ where }),
    seatingRules: await db.seatingRule.findMany({ where, include: { members: true } }),
    planVersions: await db.floorPlanVersion.findMany({ where }),
    site: await db.weddingSite.findMany({ where }),
    budgetCategories: await db.budgetCategory.findMany({ where }),
    budgetItems: await db.budgetItem.findMany({ where }),
    vendors: await db.vendor.findMany({ where }),
    vendorPayments: await db.vendorPayment.findMany({ where }),
    dayContacts: await db.dayContact.findMany({
      where: visibleContacts(weddingId),
      omit: { sourcePhone: true },
      orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
    }),
    timeline: await db.timelineItem.findMany({ where }),
    timelineShares: await db.timelineShare.findMany({
      where,
      omit: { ...HIDDEN, requestId: true },
    }),
    timelineShareContacts: await db.timelineShareContact.findMany({
      where: { share: where, contact: visibleContacts(weddingId) },
      select: { shareId: true, contactId: true },
      orderBy: [{ shareId: 'asc' }, { contactId: 'asc' }],
    }),
    aiGenerations: await db.aiGeneration.findMany({ where, omit: { inputHash: true }, ...byAge }),
    teamInvites: await db.teamInvite.findMany({ where, omit: HIDDEN, ...byAge }),
    studioLinks: await db.weddingStudioLink.findMany({
      where,
      include: { studio: { select: { name: true } } },
    }),
    activity: await db.activityLog.findMany({ where, ...byAge }),
    payments: options.payments ? await db.payment.findMany({ where }) : [],
  };
  const visible = new Set(tables.dayContacts!.map((contact) => contact.id));
  for (const item of tables.timeline!) {
    if (!visible.has(item.responsibleContactId)) item.responsibleContactId = null;
  }
  const files = await db.storedFile.findMany({
    // A removed file has no object left: it would arrive as an empty entry. One past its time
    // may still have one, and must not leave with it.
    where: {
      ...where,
      deletedAt: null,
      OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
    },
    select: { id: true, storageKey: true },
    orderBy: { id: 'asc' },
  });
  return {
    containsDietary: (tables.dietaryNotes ?? []).some((note) => note.text !== null),
    tables,
    files,
  };
}

/** One folder: data.json, a CSV per table and the files. */
export function* weddingEntries(
  data: WeddingData,
  storage: StorageProvider,
  logger: Logger,
  prefix = '',
): Generator<ZipEntry> {
  yield { name: `${prefix}data.json`, data: () => json(data.tables) };
  for (const [name, rows] of Object.entries(data.tables)) {
    if (rows.length > 0) yield { name: `${prefix}csv/${name}.csv`, data: () => toCsv(rows) };
  }
  for (const file of data.files) {
    const base = file.storageKey.slice(file.storageKey.lastIndexOf('/') + 1);
    yield {
      name: `${prefix}files/${file.id}-${base}`,
      data: async () => {
        try {
          return await storage.get(file.storageKey);
        } catch (error) {
          // One lost object must not cost the couple the rest of the export.
          logger.error({ err: error, fileId: file.id }, 'Export could not read a file');
          return Buffer.alloc(0);
        }
      },
    };
  }
}

export async function accountData(db: DbClient, userId: string) {
  return {
    profile: await db.user.findMany({ where: { id: userId }, omit: { passwordHash: true } }),
    weddings: await db.weddingMember.findMany({
      where: { userId },
      include: {
        wedding: { select: { partner1Name: true, partner2Name: true, date: true, city: true } },
      },
    }),
    studios: await db.studioMember.findMany({
      where: { userId },
      include: { studio: { select: { name: true } } },
    }),
    sessions: await db.session.findMany({ where: { userId }, omit: HIDDEN }),
    notificationSettings: await db.notificationPreference.findMany({ where: { userId } }),
    payments: await db.payment.findMany({ where: { userId } }),
  };
}

export function* accountEntries(data: Record<string, Row[]>): Generator<ZipEntry> {
  yield { name: 'account.json', data: () => json(data) };
  for (const [name, rows] of Object.entries(data)) {
    if (rows.length > 0) yield { name: `csv/${name}.csv`, data: () => toCsv(rows) };
  }
}
