import type {
  DayContactDto,
  GuestContactSourceDto,
  VendorContactSourceDto,
} from '@wp/core/contracts/day-contacts';
import { phoneDigits } from '@wp/core/delivery';
import { contactPhone } from '@wp/core/timeline';
import type { DayContact, Prisma, Vendor } from '@wp/db';
import { fullName } from '../rsvp/answers.js';

export const guestSelect = {
  id: true,
  firstName: true,
  lastName: true,
  household: { select: { phoneE164: true } },
} as const;

export const activeGuests = (weddingId: string) => ({
  weddingId,
  deletedAt: null,
  household: { weddingId, deletedAt: null, mergedIntoId: null },
});

export const visibleContacts = (weddingId: string): Prisma.DayContactWhereInput => ({
  weddingId,
  OR: [{ guestId: null }, { guest: activeGuests(weddingId) }],
});

export function guestSource(
  guest: Prisma.GuestGetPayload<{ select: typeof guestSelect }>,
): GuestContactSourceDto {
  const { phoneE164 } = guest.household;
  return {
    id: guest.id,
    name: fullName(guest),
    phoneE164: phoneDigits(phoneE164) ? phoneE164 : null,
  };
}

export const vendorSelect = {
  id: true,
  name: true,
  contactName: true,
  phone: true,
  updatedAt: true,
} as const;
type SourceVendor = Pick<Vendor, keyof typeof vendorSelect>;

export function vendorSource(vendor: SourceVendor, timezone: string): VendorContactSourceDto {
  const name = vendor.contactName?.trim() || vendor.name;
  const phoneE164 = contactPhone(vendor.phone, timezone);
  return {
    id: vendor.id,
    name,
    company: name === vendor.name ? null : vendor.name,
    phoneE164,
    valid: phoneE164 !== null,
  };
}

export function contactView(
  row: DayContact,
  timezone: string,
  showGuest: boolean,
  inActiveShare: boolean,
  vendor?: Pick<Vendor, 'id' | 'phone' | 'updatedAt'>,
): DayContactDto {
  const contact: DayContactDto = {
    id: row.id,
    inActiveShare,
    eventId: row.eventId,
    name: row.name,
    role: row.role,
    company: row.company,
    phoneE164: row.phoneE164,
    email: row.email,
    arrivalTime: row.arrivalTime,
    callFor: row.callFor,
    privateNote: row.privateNote,
    sortOrder: row.sortOrder,
    version: row.version,
  };
  if (showGuest && row.guestId) contact.guestId = row.guestId;
  if (vendor) {
    contact.vendorId = vendor.id;
    const phoneE164 = contactPhone(vendor.phone, timezone);
    if (phoneE164 !== row.phoneE164 && phoneE164 !== row.sourcePhone) {
      contact.vendorPhoneChange = {
        phoneE164,
        valid: phoneE164 !== null,
        vendorUpdatedAt: vendor.updatedAt.toISOString(),
      };
    }
  }
  return contact;
}
