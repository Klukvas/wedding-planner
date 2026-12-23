/** How long the editor offers the look that a change of template took away. */
import { describe, expect, it } from 'vitest';
import { applyToState, undoPatch, type DraftState } from '../src/components/site/editor/merge';
import { offerStands, offerAfter, type Offer } from '../src/components/site/editor/restore-offer';

const mine = { accent: '#7a1f4b' };
const state = (
  templateKey: DraftState['templateKey'],
  tokens: DraftState['tokens'] = {},
): DraftState => ({
  templateKey,
  tokens,
  content: {},
  sections: [],
  dressColors: [],
  gift: null,
  photoAlbumUrl: null,
  envelopeEnabled: true,
  slots: {},
  gallery: [],
  focus: {},
});

/** Choosing a template takes the couple's colours off, as the editor does it. */
function choose(offer: Offer | null, now: DraftState, templateKey: DraftState['templateKey']) {
  const next = offerAfter(offer, now, templateKey);
  return { offer: next, now: applyToState(now, { templateKey, tokens: {} }) };
}

const restore = (offer: Offer, now: DraftState) =>
  applyToState(now, undoPatch(now, offer.before, { templateKey: offer.templateKey, tokens: {} }));

describe('the offer to bring the colours back', () => {
  it('is made only when there was something to lose', () => {
    expect(choose(null, state('olive'), 'letter').offer).toBeNull();
    const { offer, now } = choose(null, state('olive', mine), 'letter');
    expect(offerStands(offer!, now)).toBe(true);
  });

  it('follows a look at further templates and still returns the first one', () => {
    const first = choose(null, state('olive', mine), 'letter');
    const second = choose(first.offer, first.now, 'ticket');
    expect(offerStands(second.offer!, second.now)).toBe(true);
    expect(restore(second.offer!, second.now)).toMatchObject({
      templateKey: 'olive',
      tokens: mine,
    });
    // Back on the first template by hand: its colours are still to be had.
    const third = choose(second.offer, second.now, 'olive');
    expect(restore(third.offer!, third.now)).toMatchObject({ templateKey: 'olive', tokens: mine });
  });

  it('ends when colours are chosen anew or the template changes under it', () => {
    const { offer, now } = choose(null, state('olive', mine), 'letter');
    expect(offerStands(offer!, { ...now, tokens: { accent: '#224466' } })).toBe(false);
    expect(offerStands(offer!, { ...now, templateKey: 'photo' })).toBe(false);
  });
});
