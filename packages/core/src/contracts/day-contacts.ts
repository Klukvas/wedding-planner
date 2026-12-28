import { z } from 'zod';
import { contactPhone } from '../timeline/contacts.js';
import { emailSchema, idSchema, localTimeSchema, textSchema, versionSchema } from './common.js';

export const DAY_CONTACT_ROLES = [
  'groom',
  'bride',
  'parent',
  'witness',
  'coordinator',
  'host',
  'venue',
  'photographer',
  'videographer',
  'music',
  'decorator',
  'transport',
  'other',
] as const;
export type DayContactRole = (typeof DAY_CONTACT_ROLES)[number];

const fields = {
  role: z.enum(DAY_CONTACT_ROLES),
  eventId: idSchema.nullable().optional(),
  company: textSchema(160).nullable().optional(),
  email: emailSchema.nullable().optional(),
  arrivalTime: localTimeSchema.nullable().optional(),
  callFor: textSchema(300).nullable().optional(),
  privateNote: textSchema(2000).nullable().optional(),
};
const name = textSchema(161, 1);
// Both national formats are accepted. The wedding timezone breaks ties on the server.
const phone = z
  .string()
  .max(32)
  .refine((value) => contactPhone(value, 'Europe/Kyiv') !== null, 'invalid_phone')
  .nullable();

const phoneE164 = z
  .string()
  .regex(/^\+[1-9]\d{6,14}$/)
  .nullable();

const creation = { ...fields, requestId: z.uuid() };

export const createDayContactSchema = z.discriminatedUnion('source', [
  z.strictObject({ ...creation, source: z.literal('manual'), name, phone: phone.optional() }),
  z.strictObject({ ...creation, source: z.literal('guest'), guestId: idSchema, name, phoneE164 }),
  z.strictObject({
    ...creation,
    source: z.literal('vendor'),
    vendorId: idSchema,
    name,
    sourceCompany: textSchema(120, 1).nullable(),
    phoneE164,
  }),
]);

export const updateDayContactSchema = z
  .strictObject({
    ...fields,
    name,
    phone,
    sortOrder: z.number().int().min(0).max(10_000),
  })
  .partial()
  .extend({ version: versionSchema, confirmActiveShare: z.boolean().optional() })
  .refine(
    (input) => Object.keys(input).some((key) => key !== 'version' && key !== 'confirmActiveShare'),
    'empty_patch',
  );

export const dayContactParamsSchema = z.strictObject({ weddingId: idSchema, contactId: idSchema });
export const deleteDayContactQuerySchema = z.strictObject({
  version: z.string().regex(/^\d+$/).transform(Number).pipe(versionSchema),
  confirmActiveShare: z
    .enum(['true', 'false'])
    .transform((value) => value === 'true')
    .optional(),
});
export const refreshVendorPhoneSchema = z.strictObject({
  version: versionSchema,
  vendorUpdatedAt: z.iso.datetime(),
  phoneE164,
  confirmActiveShare: z.boolean().optional(),
});

export type CreateDayContactInput = z.input<typeof createDayContactSchema>;
export type UpdateDayContactInput = z.input<typeof updateDayContactSchema>;
export type RefreshVendorPhoneInput = z.input<typeof refreshVendorPhoneSchema>;

export interface GuestContactSourceDto {
  id: string;
  name: string;
  phoneE164: string | null;
}

export interface VendorContactSourceDto extends GuestContactSourceDto {
  company: string | null;
  valid: boolean;
}

export interface DayContactDto {
  id: string;
  eventId: string | null;
  name: string;
  role: DayContactRole;
  company: string | null;
  phoneE164: string | null;
  email: string | null;
  arrivalTime: string | null;
  callFor: string | null;
  privateNote: string | null;
  sortOrder: number;
  version: number;
  /** Includes expired, unrevoked links because a date change can reopen them. */
  inActiveShare: boolean;
  guestId?: string;
  vendorId?: string;
  vendorPhoneChange?: {
    phoneE164: string | null;
    vendorUpdatedAt: string;
    valid: boolean;
  };
}

export interface DayContactListDto {
  contacts: DayContactDto[];
  limit: number;
  canWrite: boolean;
  canCopyGuests: boolean;
  canCopyVendors: boolean;
}
