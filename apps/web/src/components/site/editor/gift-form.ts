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

/**
 * The gift as it was when the person began on the fields they are typing in, so that a partner's
 * change to one of them meanwhile is told apart from the person's own. Undefined when there is none.
 */
export function typedOver(saved: Gift | null, based: Partial<GiftFields>): Gift | null | undefined {
  const now = giftFields(saved);
  if ((Object.keys(based) as (keyof GiftFields)[]).every((key) => based[key] === now[key]))
    return undefined;
  return readGift({ ...now, ...based }, saved).gift;
}

/** What the fields being typed in are based on, once the gift just read has been handed on. */
export function rebased(
  based: Partial<GiftFields>,
  sent: Gift | null,
  invalid: ReadonlySet<GiftError>,
): Partial<GiftFields> {
  const now = giftFields(sent);
  const out: Partial<GiftFields> = {};
  for (const key of Object.keys(based) as (keyof GiftFields)[]) {
    const group: readonly (keyof GiftFields)[] = key === 'mono' || key === 'blik' ? [key] : BANK;
    // A group that cannot be saved yet has sent nothing of its own.
    const waiting = group.some((field) => invalid.has(field as GiftError));
    out[key] = waiting ? based[key] : now[key];
  }
  return out;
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
