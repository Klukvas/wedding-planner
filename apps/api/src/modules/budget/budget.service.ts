/**
 * The budget of one wedding. It stays readable on a plan without it, so nothing entered is ever
 * held hostage by a lapse; changing it needs the plan. Every nested id is matched against the
 * wedding before it is used.
 */
import { Inject, Injectable } from '@nestjs/common';
import {
  DEFAULT_CATEGORIES,
  budgetTotals,
  itemTotals,
  paymentTotals,
  vendorOutstanding,
} from '@wp/core/budget';
import type {
  BudgetDto,
  createCategorySchema,
  createItemSchema,
  createPaymentSchema,
  createVendorSchema,
  CreatedDto,
  updateCategorySchema,
  updateItemSchema,
  updatePaymentSchema,
  updateVendorSchema,
} from '@wp/core/contracts/budget';
import { AppError } from '@wp/core/errors';
import { can } from '@wp/core/policy';
import { fromDbDate, toDbDate, todayIn } from '@wp/core/time';
import type { Db } from '@wp/db';
import type { z } from 'zod';
import type { SessionContext, WeddingContext } from '../../access/types.js';
import type { Logger } from '../../common/logger.js';
import { ActivityLog } from '../../infra/activity-log.js';
import { Plans } from '../../infra/plans.js';
import { briefly } from '../../infra/stored-files.js';
import { DB, LOGGER } from '../../infra/tokens.js';
import { lockWedding, transact, type Tx } from '../../infra/transaction.js';
import { STORAGE, type StorageProvider } from '../../providers/storage/storage.js';
import { userActor } from '../guests/actor.js';
import { dropFile } from './contracts.service.js';

export const BUDGET_LIMITS = { categories: 50, items: 500, vendors: 200, payments: 1000 } as const;

const INITIALIZED = 'budget.initialized';

export interface Caller {
  context: WeddingContext;
  session: SessionContext;
}

const full = (name: keyof typeof BUDGET_LIMITS) =>
  new AppError('limit_reached', 'Limit reached', { name, limit: BUDGET_LIMITS[name] });

/** A date the database accepts, or null to clear it. */
const optionalDate = (value: string | null | undefined) =>
  value === undefined ? undefined : value === null ? null : toDbDate(value);

@Injectable()
export class BudgetService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(STORAGE) private readonly storage: StorageProvider,
    private readonly plans: Plans,
    private readonly activity: ActivityLog,
    @Inject(LOGGER) private readonly logger: Logger,
  ) {}

  async included(weddingId: string): Promise<boolean> {
    return (await this.plans.forWedding(weddingId)).features.budget;
  }

  /** The first visit of someone who may write fills in the usual categories, once. */
  private async seed({ context, session }: Caller): Promise<void> {
    const { id: weddingId, defaultLocale } = context.wedding;
    const marker = { weddingId, action: INITIALIZED };
    if (await this.db.activityLog.findFirst({ where: marker, select: { id: true } })) return;
    await transact(this.db, async (tx) => {
      await lockWedding(tx, weddingId);
      if (await tx.activityLog.findFirst({ where: marker, select: { id: true } })) return;
      if ((await tx.budgetCategory.count({ where: { weddingId } })) === 0) {
        await tx.budgetCategory.createMany({
          data: DEFAULT_CATEGORIES[defaultLocale].map((name, sortOrder) => ({
            weddingId,
            name,
            sortOrder,
          })),
        });
      }
      await this.activity.record(
        { weddingId, actor: userActor(session), action: INITIALIZED, entityType: 'budget' },
        tx,
      );
    });
  }

  async get(caller: Caller): Promise<BudgetDto> {
    const { wedding, facts } = caller.context;
    const included = await this.included(wedding.id);
    const canWrite = included && can(facts, 'budget', 'write');
    if (canWrite) await this.seed(caller);
    const where = { weddingId: wedding.id };
    const [categories, vendors] = await Promise.all([
      this.db.budgetCategory.findMany({
        where,
        orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
        include: {
          items: { orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }] },
        },
      }),
      this.db.vendor.findMany({
        where,
        orderBy: [{ name: 'asc' }, { id: 'asc' }],
        include: {
          contractFile: true,
          payments: { orderBy: [{ dueDate: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }] },
        },
      }),
    ]);
    return {
      currency: wedding.currency,
      categories: categories.map((category) => ({
        id: category.id,
        name: category.name,
        sortOrder: category.sortOrder,
        ...itemTotals(category.items),
        items: category.items.map((item) => ({
          id: item.id,
          categoryId: item.categoryId,
          vendorId: item.vendorId,
          title: item.title,
          plannedMinor: item.plannedMinor,
          actualMinor: item.actualMinor,
          note: item.note,
          sortOrder: item.sortOrder,
        })),
      })),
      vendors: vendors.map((vendor) => {
        const sums = paymentTotals(vendor.payments);
        const file = vendor.contractFile;
        return {
          id: vendor.id,
          name: vendor.name,
          service: vendor.service,
          contactName: vendor.contactName,
          phone: vendor.phone,
          email: vendor.email,
          website: vendor.website,
          note: vendor.note,
          totalMinor: vendor.totalMinor,
          ...sums,
          outstandingMinor: vendorOutstanding(vendor.totalMinor, vendor.payments),
          contract:
            file && !file.deletedAt
              ? {
                  name: file.originalName ?? 'contract',
                  sizeBytes: file.sizeBytes,
                  mimeType: file.mimeType,
                }
              : null,
          payments: vendor.payments.map((p) => ({
            id: p.id,
            vendorId: p.vendorId,
            amountMinor: p.amountMinor,
            dueDate: fromDbDate(p.dueDate),
            paidOn: p.paidOn ? fromDbDate(p.paidOn) : null,
            status: p.status,
            note: p.note,
          })),
        };
      }),
      totals: budgetTotals(
        categories.flatMap((c) => c.items),
        vendors.flatMap((v) => v.payments),
      ),
      included,
      canWrite,
    };
  }

  /** A change under the wedding lock, so that limits and references cannot be raced. */
  private async change<T>(
    { context, session }: Caller,
    action: string,
    entityType: string,
    work: (tx: Tx, weddingId: string) => Promise<{ entityId: string; result: T }>,
  ): Promise<T> {
    const weddingId = context.wedding.id;
    await this.plans.assertFeature(weddingId, 'budget');
    return transact(this.db, async (tx) => {
      await lockWedding(tx, weddingId);
      const { entityId, result } = await work(tx, weddingId);
      await this.activity.record(
        { weddingId, actor: userActor(session), action, entityType, entityId },
        tx,
      );
      return result;
    });
  }

  private async own(found: Promise<number>): Promise<void> {
    if ((await found) === 0) throw new AppError('not_found');
  }

  createCategory(
    caller: Caller,
    input: z.output<typeof createCategorySchema>,
  ): Promise<CreatedDto> {
    return this.change(
      caller,
      'budget_category.created',
      'budget_category',
      async (tx, weddingId) => {
        const count = await tx.budgetCategory.count({ where: { weddingId } });
        if (count >= BUDGET_LIMITS.categories) throw full('categories');
        const { id } = await tx.budgetCategory.create({
          data: { weddingId, name: input.name, sortOrder: input.sortOrder ?? count },
        });
        return { entityId: id, result: { id } };
      },
    );
  }

  updateCategory(
    caller: Caller,
    id: string,
    input: z.output<typeof updateCategorySchema>,
  ): Promise<void> {
    return this.change(
      caller,
      'budget_category.updated',
      'budget_category',
      async (tx, weddingId) => {
        await this.own(
          tx.budgetCategory
            .updateMany({ where: { id, weddingId }, data: input })
            .then((r) => r.count),
        );
        return { entityId: id, result: undefined };
      },
    );
  }

  removeCategory(caller: Caller, id: string): Promise<void> {
    return this.change(
      caller,
      'budget_category.deleted',
      'budget_category',
      async (tx, weddingId) => {
        await this.own(
          tx.budgetCategory.deleteMany({ where: { id, weddingId } }).then((r) => r.count),
        );
        return { entityId: id, result: undefined };
      },
    );
  }

  private async references(
    tx: Tx,
    weddingId: string,
    { categoryId, vendorId }: { categoryId?: string; vendorId?: string | null },
  ): Promise<void> {
    if (categoryId) {
      await this.own(tx.budgetCategory.count({ where: { id: categoryId, weddingId } }));
    }
    if (vendorId) await this.own(tx.vendor.count({ where: { id: vendorId, weddingId } }));
  }

  createItem(caller: Caller, input: z.output<typeof createItemSchema>): Promise<CreatedDto> {
    return this.change(caller, 'budget_item.created', 'budget_item', async (tx, weddingId) => {
      await this.references(tx, weddingId, input);
      if ((await tx.budgetItem.count({ where: { weddingId } })) >= BUDGET_LIMITS.items) {
        throw full('items');
      }
      const sortOrder =
        input.sortOrder ??
        (await tx.budgetItem.count({ where: { weddingId, categoryId: input.categoryId } }));
      const { id } = await tx.budgetItem.create({ data: { ...input, weddingId, sortOrder } });
      return { entityId: id, result: { id } };
    });
  }

  updateItem(caller: Caller, id: string, input: z.output<typeof updateItemSchema>): Promise<void> {
    return this.change(caller, 'budget_item.updated', 'budget_item', async (tx, weddingId) => {
      await this.references(tx, weddingId, input);
      await this.own(
        tx.budgetItem.updateMany({ where: { id, weddingId }, data: input }).then((r) => r.count),
      );
      return { entityId: id, result: undefined };
    });
  }

  removeItem(caller: Caller, id: string): Promise<void> {
    return this.change(caller, 'budget_item.deleted', 'budget_item', async (tx, weddingId) => {
      await this.own(tx.budgetItem.deleteMany({ where: { id, weddingId } }).then((r) => r.count));
      return { entityId: id, result: undefined };
    });
  }

  createVendor(caller: Caller, input: z.output<typeof createVendorSchema>): Promise<CreatedDto> {
    return this.change(caller, 'vendor.created', 'vendor', async (tx, weddingId) => {
      if ((await tx.vendor.count({ where: { weddingId } })) >= BUDGET_LIMITS.vendors) {
        throw full('vendors');
      }
      const { id } = await tx.vendor.create({ data: { ...input, weddingId } });
      return { entityId: id, result: { id } };
    });
  }

  updateVendor(
    caller: Caller,
    id: string,
    input: z.output<typeof updateVendorSchema>,
  ): Promise<void> {
    return this.change(caller, 'vendor.updated', 'vendor', async (tx, weddingId) => {
      await this.own(
        tx.vendor.updateMany({ where: { id, weddingId }, data: input }).then((r) => r.count),
      );
      return { entityId: id, result: undefined };
    });
  }

  /** The vendor's payments go with it, and so does the contract file. */
  async removeVendor(caller: Caller, id: string): Promise<void> {
    const file = await this.change(caller, 'vendor.deleted', 'vendor', async (tx, weddingId) => {
      const vendor = await tx.vendor.findFirst({
        where: { id, weddingId },
        include: { contractFile: true },
      });
      if (!vendor) throw new AppError('not_found');
      await tx.dayContact.updateMany({
        where: { weddingId, vendorId: id },
        data: { sourcePhone: null, version: { increment: 1 } },
      });
      await tx.vendor.delete({ where: { id } });
      if (vendor.contractFile) {
        await tx.storedFile.update({
          where: { id: vendor.contractFile.id },
          data: { expiresAt: new Date() },
        });
      }
      return { entityId: id, result: vendor.contractFile };
    });
    if (file) await briefly(dropFile(this.db, this.storage, this.logger, file));
  }

  createPayment(caller: Caller, input: z.output<typeof createPaymentSchema>): Promise<CreatedDto> {
    const { timezone } = caller.context.wedding;
    return this.change(
      caller,
      'vendor_payment.created',
      'vendor_payment',
      async (tx, weddingId) => {
        await this.references(tx, weddingId, { vendorId: input.vendorId });
        if ((await tx.vendorPayment.count({ where: { weddingId } })) >= BUDGET_LIMITS.payments) {
          throw full('payments');
        }
        const paidOn =
          input.status === 'paid' ? (input.paidOn ?? todayIn(timezone, new Date())) : null;
        const { id } = await tx.vendorPayment.create({
          data: {
            weddingId,
            vendorId: input.vendorId,
            amountMinor: input.amountMinor,
            dueDate: toDbDate(input.dueDate),
            status: input.status,
            paidOn: optionalDate(paidOn),
            note: input.note,
          },
        });
        return { entityId: id, result: { id } };
      },
    );
  }

  updatePayment(
    caller: Caller,
    id: string,
    input: z.output<typeof updatePaymentSchema>,
  ): Promise<void> {
    const { timezone } = caller.context.wedding;
    return this.change(
      caller,
      'vendor_payment.updated',
      'vendor_payment',
      async (tx, weddingId) => {
        const current = await tx.vendorPayment.findFirst({ where: { id, weddingId } });
        if (!current) throw new AppError('not_found');
        const status = input.status ?? current.status;
        // A paid payment always has a day, any other has none.
        const paidOn =
          status !== 'paid'
            ? null
            : (input.paidOn ??
              (current.paidOn ? fromDbDate(current.paidOn) : todayIn(timezone, new Date())));
        await tx.vendorPayment.update({
          where: { id },
          data: {
            ...input,
            dueDate: input.dueDate ? toDbDate(input.dueDate) : undefined,
            paidOn: optionalDate(paidOn),
          },
        });
        return { entityId: id, result: undefined };
      },
    );
  }

  removePayment(caller: Caller, id: string): Promise<void> {
    return this.change(
      caller,
      'vendor_payment.deleted',
      'vendor_payment',
      async (tx, weddingId) => {
        await this.own(
          tx.vendorPayment.deleteMany({ where: { id, weddingId } }).then((r) => r.count),
        );
        return { entityId: id, result: undefined };
      },
    );
  }
}
