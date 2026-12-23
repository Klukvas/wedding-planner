import type { TemplateKey } from '@wp/core/contracts/site';
import type { DraftState } from './merge';

/** The look a change of template took away. */
export interface Offer {
  before: DraftState;
  /** The template the couple changed to. */
  templateKey: TemplateKey;
}

/** It means something only while that template still wears its own colours and faces. */
export const offerStands = (offer: Offer, now: DraftState): boolean =>
  now.templateKey === offer.templateKey && Object.keys(now.tokens).length === 0;

/** What is on offer once `templateKey` is chosen over `now`. */
export function offerAfter(
  offer: Offer | null,
  now: DraftState,
  templateKey: TemplateKey,
): Offer | null {
  // Looking on at further templates keeps the first look on offer.
  if (offer && offerStands(offer, now)) return { ...offer, templateKey };
  return Object.keys(now.tokens).length ? { before: now, templateKey } : null;
}
