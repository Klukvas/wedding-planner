/** Request and response contracts of the budget area. Amounts are minor units. */
import { LIMITS } from '@wp/config/limits';
import { z } from 'zod';
import type { BudgetTotals } from '../budget/totals.js';
import type { Currency } from '../money.js';
import { emailSchema, httpsUrlSchema, idSchema, localDateSchema, textSchema } from './common.js';

export const CONTRACT_MAX_BYTES = LIMITS.uploadMaxBytes;

const amount = z.number().int().min(0).max(LIMITS.maxAmountMinor);
const note = textSchema(2000).nullable();
const sortOrder = z.number().int().min(0).max(100_000);

export const createCategorySchema = z.strictObject({
  name: textSchema(80, 1),
  sortOrder: sortOrder.optional(),
});
export const updateCategorySchema = createCategorySchema
  .partial()
  .refine((v) => Object.keys(v).length > 0, { message: 'empty_patch' });

const item = {
  categoryId: idSchema,
  title: textSchema(160, 1),
  plannedMinor: amount,
  actualMinor: amount.nullable(),
  vendorId: idSchema.nullable(),
  note,
  sortOrder,
};
export const createItemSchema = z.strictObject({
  ...item,
  plannedMinor: item.plannedMinor.default(0),
  actualMinor: item.actualMinor.optional(),
  vendorId: item.vendorId.optional(),
  note: item.note.optional(),
  sortOrder: item.sortOrder.optional(),
});
export const updateItemSchema = z
  .strictObject(item)
  .partial()
  .refine((v) => Object.keys(v).length > 0, { message: 'empty_patch' });

const vendor = {
  name: textSchema(120, 1),
  service: textSchema(120).nullable(),
  contactName: textSchema(120).nullable(),
  /** Kept as written: vendors give landlines, extensions and foreign numbers. */
  phone: textSchema(40).nullable(),
  email: emailSchema.nullable(),
  website: httpsUrlSchema.nullable(),
  note,
  totalMinor: amount.nullable(),
};
export const createVendorSchema = z.strictObject({
  name: vendor.name,
  service: vendor.service.optional(),
  contactName: vendor.contactName.optional(),
  phone: vendor.phone.optional(),
  email: vendor.email.optional(),
  website: vendor.website.optional(),
  note: vendor.note.optional(),
  totalMinor: vendor.totalMinor.optional(),
});
export const updateVendorSchema = z
  .strictObject(vendor)
  .partial()
  .refine((v) => Object.keys(v).length > 0, { message: 'empty_patch' });

const payment = {
  vendorId: idSchema,
  amountMinor: amount.min(1),
  dueDate: localDateSchema,
  status: z.enum(['planned', 'paid', 'cancelled']),
  paidOn: localDateSchema.nullable(),
  note,
};
export const createPaymentSchema = z.strictObject({
  vendorId: payment.vendorId,
  amountMinor: payment.amountMinor,
  dueDate: payment.dueDate,
  status: payment.status.default('planned'),
  paidOn: payment.paidOn.optional(),
  note: payment.note.optional(),
});
export const updatePaymentSchema = z
  .strictObject(payment)
  .omit({ vendorId: true })
  .partial()
  .refine((v) => Object.keys(v).length > 0, { message: 'empty_patch' });

export const budgetParamsSchema = z.object({ weddingId: idSchema });
export const categoryParamsSchema = budgetParamsSchema.extend({ categoryId: idSchema });
export const itemParamsSchema = budgetParamsSchema.extend({ itemId: idSchema });
export const vendorParamsSchema = budgetParamsSchema.extend({ vendorId: idSchema });
export const paymentParamsSchema = budgetParamsSchema.extend({ paymentId: idSchema });

export interface ContractDto {
  name: string;
  sizeBytes: number;
  mimeType: string;
}

export interface PaymentDto {
  id: string;
  vendorId: string;
  amountMinor: number;
  dueDate: string;
  paidOn: string | null;
  status: 'planned' | 'paid' | 'cancelled';
  note: string | null;
}

export interface VendorDto {
  id: string;
  name: string;
  service: string | null;
  contactName: string | null;
  phone: string | null;
  email: string | null;
  website: string | null;
  note: string | null;
  totalMinor: number | null;
  paidMinor: number;
  scheduledMinor: number;
  /** Agreed total minus what was paid; null without a total. */
  outstandingMinor: number | null;
  contract: ContractDto | null;
  payments: PaymentDto[];
}

export interface BudgetItemDto {
  id: string;
  categoryId: string;
  vendorId: string | null;
  title: string;
  plannedMinor: number;
  actualMinor: number | null;
  note: string | null;
  sortOrder: number;
}

export interface BudgetCategoryDto {
  id: string;
  name: string;
  sortOrder: number;
  plannedMinor: number;
  actualMinor: number;
  items: BudgetItemDto[];
}

export interface BudgetDto {
  currency: Currency;
  categories: BudgetCategoryDto[];
  vendors: VendorDto[];
  totals: BudgetTotals;
  /** False on the free plan: what exists stays readable. */
  included: boolean;
  canWrite: boolean;
}

export interface CreatedDto {
  id: string;
}
