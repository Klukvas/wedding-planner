import { describe, expect, it } from 'vitest';
import { giftFields, readGift, settle } from '../src/components/site/editor/gift-form';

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

  it('keeps the saved number while a new one is half typed', () => {
    const saved = { blikPhone: '+48600000000' };
    const read = readGift({ ...giftFields(saved), blik: '+4' }, saved);
    expect(read.gift).toEqual(saved);
    expect([...read.invalid]).toEqual(['blik']);
  });
});
