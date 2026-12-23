/**
 * The gift fields. Only what the person has typed is kept, over what is saved, so a partner's
 * change shows up and a value that cannot be saved yet is not forgotten.
 */
import { giftSchema, type Gift } from '@wp/core/contracts/site';

export interface GiftFields {
  mono: string;
  blik: string;
  recipient: string;
  iban: string;
  bankName: string;
  title: string;
}

export type GiftError = 'mono' | 'blik' | 'iban' | 'recipient';

const BANK = ['recipient', 'iban', 'bankName', 'title'] as const;

export const giftFields = (gift: Gift | null): GiftFields => ({
  mono: gift?.monoJarUrl ?? '',
  blik: gift?.blikPhone ?? '',
  recipient: gift?.bank?.recipient ?? '',
  iban: gift?.bank?.iban ?? '',
  bankName: gift?.bank?.bankName ?? '',
  title: gift?.bank?.title ?? '',
});

/** What can be saved of the form; a half-typed group keeps what was saved before. */
export function readGift(form: GiftFields, saved: Gift | null) {
  const invalid = new Set<GiftError>();
  const gift: Gift = {};

  if (form.mono.trim()) {
    const parsed = giftSchema.safeParse({ monoJarUrl: form.mono });
    if (parsed.success) gift.monoJarUrl = parsed.data.monoJarUrl;
    else {
      invalid.add('mono');
      gift.monoJarUrl = saved?.monoJarUrl;
    }
  }
  if (form.blik.trim()) {
    const parsed = giftSchema.safeParse({ blikPhone: form.blik });
    if (parsed.success) gift.blikPhone = parsed.data.blikPhone;
    else {
      invalid.add('blik');
      gift.blikPhone = saved?.blikPhone;
    }
  }
  const { recipient, iban, bankName, title } = form;
  if (BANK.some((key) => form[key].trim())) {
    const parsed = giftSchema.safeParse({ bank: { recipient, iban, bankName, title } });
    if (parsed.success) gift.bank = parsed.data.bank;
    else {
      for (const issue of parsed.error.issues) {
        const key = issue.path[1];
        if (key === 'iban' || key === 'recipient') invalid.add(key);
      }
      gift.bank = saved?.bank;
    }
  }
  const empty = !gift.monoJarUrl && !gift.blikPhone && !gift.bank;
  return { gift: empty ? null : gift, invalid };
}

/** Lets a finished field follow what is saved again; anything not yet savable stays typed. */
export function settle(
  edits: Partial<GiftFields>,
  key: keyof GiftFields,
  saved: Gift | null,
): Partial<GiftFields> {
  const { invalid } = readGift({ ...giftFields(saved), ...edits }, saved);
  const group: readonly (keyof GiftFields)[] = key === 'mono' || key === 'blik' ? [key] : BANK;
  if (group.some((field) => invalid.has(field as GiftError))) return edits;
  const rest = { ...edits };
  delete rest[key];
  return rest;
}
