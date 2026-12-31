import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyDraft, mergeStart } from '../src/components/wedding/wizard/draft';
import { safeNext } from '../src/lib/safe-next';
import {
  checkStart,
  forgetStart,
  NAME_MAX,
  readStart,
  START_PATH,
  writeStart,
} from '../src/lib/start-wedding';

const STORED = 'wp-draft:start-wedding';

/** The tab storage of a browser, enough for these helpers. */
function fakeSession() {
  const items = new Map<string, string>();
  return {
    items,
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
    removeItem: (key: string) => void items.delete(key),
  };
}

let session: ReturnType<typeof fakeSession>;
beforeEach(() => {
  session = fakeSession();
  vi.stubGlobal('window', { sessionStorage: session, localStorage: fakeSession() });
});
afterEach(() => vi.unstubAllGlobals());

describe('the values of the home page card', () => {
  it('go round the tab storage trimmed', () => {
    writeStart({ partner1: ' Олена ', partner2: 'Андрій', date: '2027-06-12' });
    expect(readStart()).toEqual({ partner1: 'Олена', partner2: 'Андрій', date: '2027-06-12' });
    // Read twice, as StrictMode does: nothing is lost.
    expect(readStart()).not.toBeNull();
  });

  it('are not written when nothing is filled, and an empty card forgets older ones', () => {
    writeStart({ partner1: '  ', partner2: '', date: '' });
    expect(session.items.size).toBe(0);
    writeStart({ partner1: 'Олена', partner2: '', date: '' });
    writeStart({ partner1: '', partner2: '', date: '' });
    expect(readStart()).toBeNull();
  });

  it('survive no damage: broken JSON, wrong types, wrong dates', () => {
    session.setItem(STORED, '{oops');
    expect(readStart()).toBeNull();
    session.setItem(STORED, JSON.stringify({ at: Date.now(), value: { partner1: 7, date: 'x' } }));
    expect(readStart()).toBeNull();
    expect(checkStart({ partner1: 'А', date: '2027-02-30' })).toEqual({
      partner1: 'А',
      partner2: '',
      date: '',
    });
    expect(checkStart({ partner2: 'Б', date: '12.06.2027' })?.date).toBe('');
    expect(checkStart('Олена')).toBeNull();
  });

  it('keep a name within the limit of the contract', () => {
    const start = checkStart({ partner1: 'а'.repeat(NAME_MAX + 20) });
    expect(start?.partner1).toHaveLength(NAME_MAX);
  });

  it('expire after a day', () => {
    const value = { partner1: 'Олена', partner2: '', date: '' };
    session.setItem(STORED, JSON.stringify({ at: Date.now() - 86_400_001, value }));
    expect(readStart()).toBeNull();
  });

  it('can be cleared without reading', () => {
    writeStart({ partner1: 'Олена', partner2: '', date: '' });
    forgetStart();
    expect(session.items.size).toBe(0);
  });
});

describe('the card going into the wizard draft', () => {
  const saved = { ...emptyDraft('uk'), partner1: 'Ірина', partner2: 'Тарас', step: 3 };

  it('replaces filled fields and keeps saved ones where the card was empty', () => {
    const merged = mergeStart(saved, { partner1: 'Олена', partner2: '', date: '' });
    expect(merged).toMatchObject({ partner1: 'Олена', partner2: 'Тарас', date: '' });
    // Names done, date not: the wizard opens on the date.
    expect(merged.step).toBe(1);
  });

  it('opens on the first unanswered of names and date', () => {
    const fresh = emptyDraft('uk');
    expect(mergeStart(fresh, { partner1: 'Олена', partner2: '', date: '2027-06-12' }).step).toBe(0);
    expect(
      mergeStart(fresh, { partner1: 'Олена', partner2: 'Андрій', date: '2027-06-12' }).step,
    ).toBe(2);
  });

  it('changes nothing without values', () => {
    expect(mergeStart(saved, null)).toBe(saved);
  });
});

describe('the way on after sign-up', () => {
  it('is a fixed cabinet path that the login page also accepts', () => {
    expect(START_PATH).toBe('/app/new');
    expect(safeNext(START_PATH)).toBe(START_PATH);
  });
});
