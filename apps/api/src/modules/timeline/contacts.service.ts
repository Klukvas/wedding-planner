import { Inject, Injectable } from '@nestjs/common';
import { LIMITS } from '@wp/config/limits';
import type {
  CreateDayContactInput,
  DayContactListDto,
  GuestContactSourceDto,
  RefreshVendorPhoneInput,
  UpdateDayContactInput,
  VendorContactSourceDto,
} from '@wp/core/contracts/day-contacts';
import { AppError } from '@wp/core/errors';
import { can } from '@wp/core/policy';
import { contactPhone } from '@wp/core/timeline';
import type { Db, Prisma } from '@wp/db';
import type { WeddingContext } from '../../access/types.js';
import { WeddingAccessService } from '../../access/wedding-access.js';
import type { AppConfig } from '../../config/env.js';
import { ActivityLog } from '../../infra/activity-log.js';
import { CONFIG, DB } from '../../infra/tokens.js';
import { lockHouseholds, transact, type Tx } from '../../infra/transaction.js';
import { userActor } from '../guests/actor.js';
import { eraseDayContacts } from '../privacy/day-contacts.js';
import {
  activeGuests,
  contactView,
  guestSelect,
  guestSource,
  vendorSelect,
  vendorSource,
  visibleContacts,
} from './contact-view.js';
import { sharedContactIds } from './share-state.js';
import type { Caller } from './timeline.service.js';
import { timelineAccess, snapshot } from './timeline-access.js';

const limit = LIMITS.maxDayContactsPerWedding;

async function checkEvent(tx: Tx, weddingId: string, id?: string | null) {
  if (id && !(await tx.event.count({ where: { id, weddingId } }))) throw new AppError('not_found');
}

async function current(tx: Tx, weddingId: string, id: string, version: number) {
  const contact = await tx.dayContact.findFirst({
    where: { id, ...visibleContacts(weddingId) },
    select: { version: true, vendorId: true },
  });
  if (!contact) throw new AppError('not_found');
  if (contact.version !== version) throw new AppError('stale_version');
  return contact;
}

async function save(
  tx: Tx,
  weddingId: string,
  id: string,
  version: number,
  data: Prisma.DayContactUncheckedUpdateManyInput,
) {
  const { count } = await tx.dayContact.updateMany({
    where: { id, weddingId, version },
    data: { ...data, version: { increment: 1 } },
  });
  if (!count) throw new AppError('stale_version');
}

@Injectable()
export class ContactsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CONFIG) private readonly config: AppConfig,
    private readonly activity: ActivityLog,
    private readonly access: WeddingAccessService,
  ) {}

  private assertSource({ facts }: WeddingContext, source: 'guest' | 'vendor') {
    if (source === 'vendor' && !this.config.features.budget) throw new AppError('not_found');
    if (!can(facts, source === 'guest' ? 'guests' : 'budget', 'read')) {
      throw new AppError('forbidden');
    }
  }

  async list(caller: Caller): Promise<DayContactListDto> {
    return this.db.$transaction(async (tx) => {
      const { wedding, facts } = await timelineAccess(tx, this.access, caller, 'read');
      const weddingId = wedding.id;
      const canWrite = can(facts, 'timeline', 'write');
      const guests = can(facts, 'guests', 'read');
      const budget = this.config.features.budget && can(facts, 'budget', 'read');
      const shared = await sharedContactIds(tx, weddingId);
      const rows = await tx.dayContact.findMany({
        where: visibleContacts(weddingId),
        orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
      });
      const ids = rows.flatMap((row) => (row.vendorId ? [row.vendorId] : []));
      const vendors =
        budget && ids.length
          ? await tx.vendor.findMany({
              where: { weddingId, id: { in: ids } },
              select: { id: true, phone: true, updatedAt: true },
            })
          : [];
      const byId = new Map(vendors.map((vendor) => [vendor.id, vendor]));
      return {
        contacts: rows.map((row) =>
          contactView(
            row,
            wedding.timezone,
            guests,
            shared.has(row.id),
            row.vendorId ? byId.get(row.vendorId) : undefined,
          ),
        ),
        limit,
        canWrite,
        canCopyGuests: canWrite && guests,
        canCopyVendors: canWrite && budget,
      };
    }, snapshot);
  }

  async guests(caller: Caller): Promise<GuestContactSourceDto[]> {
    return this.db.$transaction(async (tx) => {
      const context = await timelineAccess(tx, this.access, caller, 'writerRead');
      this.assertSource(context, 'guest');
      const rows = await tx.guest.findMany({
        where: activeGuests(context.wedding.id),
        select: guestSelect,
        orderBy: [{ firstName: 'asc' }, { lastName: 'asc' }, { id: 'asc' }],
      });
      return rows.map(guestSource);
    }, snapshot);
  }

  async vendors(caller: Caller): Promise<VendorContactSourceDto[]> {
    return this.db.$transaction(async (tx) => {
      const context = await timelineAccess(tx, this.access, caller, 'writerRead');
      this.assertSource(context, 'vendor');
      const rows = await tx.vendor.findMany({
        where: { weddingId: context.wedding.id },
        select: vendorSelect,
        orderBy: [{ name: 'asc' }, { id: 'asc' }],
      });
      return rows.map((vendor) => vendorSource(vendor, context.wedding.timezone));
    }, snapshot);
  }

  private async confirmPublication(tx: Tx, weddingId: string, id: string, confirmed?: boolean) {
    if (confirmed) return;
    const published = await sharedContactIds(tx, weddingId);
    if (published.has(id)) throw new AppError('active_share_confirmation_required');
  }

  private change<T>(
    { context, session }: Caller,
    action:
      | 'day_contact.created'
      | 'day_contact.updated'
      | 'day_contact.vendor_phone_updated'
      | 'day_contact.deleted',
    work: (
      tx: Tx,
      weddingId: string,
      current: WeddingContext,
    ) => Promise<{ id: string; result: T; meta?: Prisma.InputJsonValue } | { replay: T }>,
  ): Promise<T> {
    const weddingId = context.wedding.id;
    return transact(this.db, async (tx) => {
      const latest = await timelineAccess(tx, this.access, { context, session }, 'write');
      const change = await work(tx, weddingId, latest);
      if ('replay' in change) return change.replay;
      const { id, result, meta } = change;
      await this.activity.record(
        {
          weddingId,
          actor: userActor(session),
          action,
          entityType: 'day_contact',
          entityId: id,
          meta,
        },
        tx,
      );
      return result;
    });
  }

  private async copy(tx: Tx, weddingId: string, timezone: string, input: CreateDayContactInput) {
    if (input.source === 'manual') {
      return { name: input.name, phoneE164: contactPhone(input.phone ?? null, timezone) };
    }
    if (input.source === 'guest') {
      const where = { ...activeGuests(weddingId), id: input.guestId };
      const found = await tx.guest.findFirst({ where, select: { householdId: true } });
      if (!found) throw new AppError('not_found');
      await lockHouseholds(tx, [found.householdId]);
      const guest = await tx.guest.findFirst({
        where: { ...where, householdId: found.householdId },
        select: guestSelect,
      });
      if (!guest) throw new AppError('not_found');
      const { name, phoneE164 } = guestSource(guest);
      if (name !== input.name || phoneE164 !== input.phoneE164) throw new AppError('stale_version');
      return { guestId: guest.id, name, phoneE164 };
    }
    const vendor = await tx.vendor.findFirst({
      where: { weddingId, id: input.vendorId },
      select: vendorSelect,
    });
    if (!vendor) throw new AppError('not_found');
    const { name, phoneE164, company } = vendorSource(vendor, timezone);
    if (name !== input.name || phoneE164 !== input.phoneE164 || company !== input.sourceCompany) {
      throw new AppError('stale_version');
    }
    return {
      vendorId: vendor.id,
      name,
      phoneE164,
      sourcePhone: phoneE164,
      company: input.company === undefined ? company : input.company,
    };
  }

  create(caller: Caller, input: CreateDayContactInput): Promise<{ id: string }> {
    return this.change<{ id: string }>(
      caller,
      'day_contact.created',
      async (tx, weddingId, latest) => {
        if (input.source !== 'manual') this.assertSource(latest, input.source);
        const id = input.requestId.toLowerCase();
        const existing = await tx.dayContact.findUnique({
          where: { id },
          select: { weddingId: true },
        });
        if (existing?.weddingId === weddingId) return { replay: { id } };
        // A retry of a creation whose contact is gone: only a new form gives a new request id.
        if (existing || (await tx.deletionRequest.count({ where: { dayContactId: id } }))) {
          throw new AppError('stale_version', 'Contact erased', { erased: true });
        }
        const { _count, _max } = await tx.dayContact.aggregate({
          where: { weddingId },
          _count: true,
          _max: { sortOrder: true },
        });
        if (_count >= limit) {
          throw new AppError('limit_reached', 'Limit reached', { name: 'dayContacts', limit });
        }
        await checkEvent(tx, weddingId, input.eventId);
        const copy = await this.copy(tx, weddingId, latest.wedding.timezone, input);
        const { role, eventId, company, email, arrivalTime, callFor, privateNote } = input;
        // Different weddings hold different locks and can race for the same UUID.
        const { count } = await tx.dayContact.createMany({
          skipDuplicates: true,
          data: {
            weddingId,
            id,
            role,
            eventId,
            company,
            email,
            arrivalTime,
            callFor,
            privateNote,
            ...copy,
            sortOrder: Math.min(10_000, (_max.sortOrder ?? -1) + 1),
          },
        });
        if (!count) throw new AppError('stale_version');
        return { id, result: { id }, meta: { source: input.source } };
      },
    );
  }

  update(
    caller: Caller,
    id: string,
    { version, confirmActiveShare, ...input }: UpdateDayContactInput,
  ): Promise<void> {
    return this.change(caller, 'day_contact.updated', async (tx, weddingId, latest) => {
      await current(tx, weddingId, id, version);
      await this.confirmPublication(tx, weddingId, id, confirmActiveShare);
      await checkEvent(tx, weddingId, input.eventId);
      const { phone, ...fields } = input;
      const phoneE164 =
        phone === undefined ? undefined : contactPhone(phone, latest.wedding.timezone);
      await save(tx, weddingId, id, version, { ...fields, phoneE164 });
      return { id, result: undefined, meta: { fields: Object.keys(input) } };
    });
  }

  refresh(
    caller: Caller,
    id: string,
    { version, vendorUpdatedAt, phoneE164, confirmActiveShare }: RefreshVendorPhoneInput,
  ): Promise<void> {
    return this.change(
      caller,
      'day_contact.vendor_phone_updated',
      async (tx, weddingId, latest) => {
        this.assertSource(latest, 'vendor');
        const { vendorId } = await current(tx, weddingId, id, version);
        if (!vendorId) throw new AppError('not_found');
        const vendor = await tx.vendor.findFirst({
          where: { weddingId, id: vendorId },
          select: { phone: true, updatedAt: true },
        });
        if (!vendor) throw new AppError('not_found');
        if (
          vendor.updatedAt.getTime() !== Date.parse(vendorUpdatedAt) ||
          contactPhone(vendor.phone, latest.wedding.timezone) !== phoneE164
        ) {
          throw new AppError('stale_version');
        }
        await this.confirmPublication(tx, weddingId, id, confirmActiveShare);
        await save(tx, weddingId, id, version, {
          phoneE164,
          sourcePhone: phoneE164,
        });
        return { id, result: undefined };
      },
    );
  }

  remove(caller: Caller, id: string, version: number, confirmActiveShare?: boolean): Promise<void> {
    return this.change(caller, 'day_contact.deleted', async (tx, weddingId) => {
      await current(tx, weddingId, id, version);
      await this.confirmPublication(tx, weddingId, id, confirmActiveShare);
      const count = await eraseDayContacts(
        tx,
        weddingId,
        { id, version },
        {
          at: new Date(),
          requestedByUserId: caller.session.user.id,
        },
      );
      if (!count) throw new AppError('stale_version');
      return { id, result: undefined };
    });
  }
}
