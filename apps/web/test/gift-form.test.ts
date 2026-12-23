import { describe, expect, it } from 'vitest';
import {
  giftFields,
  readGift,
  rebased,
  settle,
  typedOver,
} from '../src/components/site/editor/gift-form';

describe('gift fields', () => {
  it('keeps what cannot be saved yet after the field is left', () => {
    const edits = { blik: '+48 6', recipient: 'Олена' };
    expect(settle(edits, 'blik', null)).toEqual(edits);
    expect(settle(edits, 'recipient', null)).toEqual(edits);
  });

  it('lets a saved field follow the partner again', () => {
    const saved = { blikPhone: '+48600000000' };
    expect(settle({ blik: '+48 600 000 000' }, 'blik', saved)).toEqual({});
  });

  it('remembers what a number was typed over when a partner changes it meanwhile', () => {
    const before = { blikPhone: '+48600000000' };
    const based = { blik: giftFields(before).blik };
    expect(typedOver(before, based)).toBeUndefined();
    // Half typed, nothing of it has been sent, so the starting point stays.
    const half = readGift({ ...giftFields(before), blik: '+4' }, before);
    expect(rebased(based, half.gift, half.invalid)).toEqual(based);
    const theirs = { blikPhone: '+48611111111' };
    expect(typedOver(theirs, based)).toEqual(before);
    const whole = readGift({ ...giftFields(theirs), blik: '+48 622 222 222' }, theirs);
    expect(rebased(based, whole.gift, whole.invalid)).toEqual({ blik: '+48622222222' });
  });

  it('keeps the saved number while a new one is half typed', () => {
    const saved = { blikPhone: '+48600000000' };
    const read = readGift({ ...giftFields(saved), blik: '+4' }, saved);
    expect(read.gift).toEqual(saved);
    expect([...read.invalid]).toEqual(['blik']);
  });
});
