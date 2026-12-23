import { describe, expect, it } from 'vitest';
import { nearest } from '../src/components/guests/focus';

describe('where focus goes when a household leaves the list', () => {
  const order = ['a', 'b', 'c', 'd'];

  it('takes the next one, then those before', () => {
    expect(nearest(order, ['b'], ['b'])).toEqual(['c', 'd', 'a']);
  });

  it('takes the one before the last', () => {
    expect(nearest(order, ['d'], ['d'])).toEqual(['c', 'b', 'a']);
  });

  it('starts at the first of several ticked', () => {
    expect(nearest(order, ['c', 'b'])).toEqual(['b', 'c', 'd', 'a']);
  });

  it('has nowhere to go in an emptied list', () => {
    expect(nearest(['a'], ['a'], ['a'])).toEqual([]);
  });
});
