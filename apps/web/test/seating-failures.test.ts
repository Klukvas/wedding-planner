/**
 * Every way a request can fail: what is kept and sent again, what is refused, and what the
 * person is told about it.
 */
import { describe, expect, it } from 'vitest';
import { ApiError } from '../src/lib/api/error.js';
import { classify } from '../src/lib/floor/failure.js';
import { addElement, nudge, rename, reshape } from '../src/lib/floor/element-actions.js';
import { placeGuests } from '../src/lib/floor/seating-actions.js';
import { FAULTS, server, tick, type Editor } from './floor-server.js';

const move = (who: Editor, id: string, x: number) => {
  const element = who.engine.state.elements[id]!;
  who.engine.commitGesture([element], [{ ...element, x }], ['x', 'y']);
};

/** Lets the engine try a few times. */
const spin = async () => {
  for (let i = 0; i < 5; i += 1) await tick();
};

describe('what a failure means', () => {
  it.each([
    ['no network', new ApiError('network', 0), 'retry', 'offline'],
    ['a timeout', new DOMException('', 'TimeoutError'), 'retry', 'server'],
    ['500', new ApiError('internal_error', 500), 'retry', 'server'],
    ['502', new ApiError('internal_error', 502), 'retry', 'server'],
    ['503', new ApiError('unavailable', 503), 'retry', 'server'],
    ['a reply that cannot be read', new ApiError('internal_error', 200), 'retry', 'server'],
    ['a 404 that is not from the API', new ApiError('internal_error', 404), 'retry', 'server'],
    ['429', new ApiError('rate_limited', 429, { retryAfter: 7 }), 'retry', 'busy'],
    ['401', new ApiError('unauthenticated', 401), 'retry', 'signed_out'],
    ['an old CSRF token', new ApiError('csrf_failed', 403), 'retry', 'signed_out'],
    ['403', new ApiError('forbidden', 403), 'no_access', undefined],
    ['view only', new ApiError('read_only', 403), 'no_access', undefined],
    ['404', new ApiError('not_found', 404), 'no_access', undefined],
    ['409', new ApiError('stale_version', 409), 'stale', undefined],
    ['412', new ApiError('internal_error', 412), 'stale', undefined],
    ['400', new ApiError('validation_failed', 400), 'refused', undefined],
    ['the plan limit', new ApiError('plan_limit_reached', 403), 'refused', undefined],
    ['a bug', new TypeError('x'), 'refused', undefined],
  ])('%s', (_, error, kind, link) => {
    const failure = classify(error);
    expect(failure.kind).toBe(kind);
    expect(failure.kind === 'retry' ? failure.link : undefined).toBe(link);
  });
});

const PASSING = [
  ['500', FAULTS.s500, 'server'],
  ['502', FAULTS.s502, 'server'],
  ['503', FAULTS.s503, 'server'],
  ['a timeout', FAULTS.timeout, 'server'],
  ['429', FAULTS.busy, 'busy'],
  ['401', FAULTS.signedOut, 'signed_out'],
] as const;

describe('a failure that passes', () => {
  it.each(PASSING)('%s keeps the edits and saves them afterwards', async (_, fault, link) => {
    const s = server();
    const me = s.editor('me');
    me.down(fault);
    move(me, 't7', 300);
    move(me, 't8', 700);
    await spin();
    expect(me.engine.state).toMatchObject({ link, pending: 2, failed: false });
    expect(me.engine.state.elements.t7!.x).toBe(300);
    expect(me.kinds()).toEqual([]);

    me.up();
    me.later(60_000);
    await me.engine.settled();
    await me.engine.poll();
    expect([s.element('t7').x, s.element('t8').x]).toEqual([300, 700]);
    expect(me.engine.state).toMatchObject({ link: 'ok', pending: 0, failed: false });
    expect(me.kinds()).toEqual([]);
  });

  it.each([
    ['502', FAULTS.s502],
    ['a timeout', FAULTS.timeout],
    ['500', FAULTS.s500],
  ])('%s after the server did it: repeated safely, still mine to undo', async (_, fault) => {
    const s = server();
    const me = s.editor('me');
    me.fail(fault, { applied: true });
    move(me, 't7', 300);
    await me.engine.settled();
    me.fail(fault, { applied: true });
    rename(me.engine, me.engine.state.elements.t8!, '80');
    await me.engine.settled();
    me.fail(fault, { applied: true });
    placeGuests(me.engine, ['g1'], { elementId: 't8', seatIndex: 0 });
    await me.engine.settled();
    expect(me.kinds()).toEqual([]);
    expect(s.element('t7').x).toBe(300);
    expect(s.element('t8').tableLabel).toBe('80');
    expect(s.seat('g1')).toEqual({ elementId: 't8', seatIndex: 0 });
    for (let i = 0; i < 3; i += 1) me.engine.undo();
    await me.engine.settled();
    expect(me.kinds()).toEqual([]);
    expect([s.element('t7').x, s.element('t8').tableLabel, s.seat('g1')]).toEqual([200, '8', null]);
  });

  it('keeps an autoseat proposal whose reply was lost, without blaming the partner', async () => {
    const s = server();
    const me = s.editor('me');
    const proposal = await me.engine.adapter.seating!.autoseat(false);
    me.fail(FAULTS.s502, { applied: true });
    me.engine.applyProposal(proposal.ops, proposal.revision);
    await me.engine.settled();
    expect(me.kinds()).toEqual([]);
    expect(s.seat('g1')).not.toBeNull();
    expect(Object.keys(me.engine.state.assignments)).toHaveLength(3);
  });

  it('waits as long as a 429 says before the next write or read', async () => {
    const s = server();
    const me = s.editor('me');
    me.fail(FAULTS.busy);
    move(me, 't7', 300);
    await me.engine.settled();
    expect(me.waits).toEqual([30_000]);
    expect(s.element('t7').x).toBe(300);
    me.later(30_000);

    me.fail(FAULTS.busy);
    await me.engine.poll();
    expect(me.engine.state.link).toBe('busy');
    s.editor('them').engine.change((doc) => void (doc.elements.t8!.x = 900));
    await tick();
    await me.engine.poll();
    expect(me.engine.state.elements.t8!.x).toBe(600);
    me.later(30_000);
    await me.engine.poll();
    expect(me.engine.state.elements.t8!.x).toBe(900);
    expect(me.engine.state.link).toBe('ok');
  });

  it('holds other writes back for the pause a 429 asked for', async () => {
    const s = server();
    const me = s.editor('me');
    me.down(FAULTS.busy);
    move(me, 't7', 300);
    await spin();
    me.up();
    me.waits.length = 0;
    rename(me.engine, me.engine.state.elements.t8!, '80');
    await me.engine.settled();
    expect(me.waits).toContain(30_000);
    expect([s.element('t7').x, s.element('t8').tableLabel]).toEqual([300, '80']);
  });

  it('does not take the banner down because a read got through while a write does not', async () => {
    const s = server();
    const me = s.editor('me');
    me.fail(FAULTS.s502, { times: 1 });
    const links: string[] = [];
    me.engine.store.subscribe((now, before) => now.link !== before.link && links.push(now.link));
    me.down(FAULTS.s502);
    move(me, 't7', 300);
    await spin();
    me.up();
    me.hold();
    await tick();
    expect(links).toEqual(['server']);
    me.release();
    await me.engine.settled();
    expect(links).toEqual(['server', 'ok']);
  });
});

describe('a look at the server before acting', () => {
  it('that fails keeps the right banner and the undo of an added table waiting', async () => {
    const s = server();
    const me = s.editor('me');
    const id = addElement(me.engine, 'round', { x: 900, y: 900 })!;
    await me.engine.settled();
    me.down(FAULTS.signedOut);
    me.engine.undo();
    await spin();
    expect(me.engine.state).toMatchObject({ link: 'signed_out', pending: 1 });
    me.up();
    await me.engine.settled();
    expect(s.element(id).deleted).toBe(true);
  });

  it('that fails after a stale reply does not blame the partner', async () => {
    const s = server();
    const me = s.editor('me');
    const proposal = await me.engine.adapter.seating!.autoseat(false);
    me.fail(FAULTS.s502, { applied: true });
    const read = me.engine.adapter.changes;
    let broken = 1;
    me.engine.adapter.changes = (since) =>
      broken-- > 0 ? Promise.reject(FAULTS.s502()) : read(since);
    me.engine.applyProposal(proposal.ops, proposal.revision);
    await me.engine.settled();
    expect(me.kinds()).toEqual([]);
    expect(Object.keys(me.engine.state.assignments)).toHaveLength(3);
  });

  it('a write that succeeds does not hide that reading was refused', async () => {
    const s = server();
    const me = s.editor('me');
    const read = me.engine.adapter.changes;
    let refused = true;
    me.engine.adapter.changes = (since) =>
      refused ? Promise.reject(new ApiError('not_found', 404)) : read(since);
    me.hold();
    move(me, 't7', 300);
    await me.engine.poll();
    expect(me.engine.state.canWrite).toBe(false);
    me.release();
    await me.engine.settled();
    refused = false;
    await me.engine.poll();
    expect(me.engine.state).toMatchObject({ link: 'ok', canWrite: true });
  });
});

describe('access taken away', () => {
  it.each([
    ['403', () => new ApiError('forbidden', 403)],
    ['404', () => new ApiError('not_found', 404)],
  ])('%s refuses what is unsent, says so and stops editing', async (_, fault) => {
    const s = server();
    const me = s.editor('me');
    me.down(fault);
    move(me, 't7', 300);
    await me.engine.settled();
    await tick();
    expect(me.engine.state).toMatchObject({ link: 'no_access', canWrite: false, pending: 0 });
    expect(me.kinds()).toEqual(['error']);
    expect(s.element('t7').x).toBe(200);
    move(me, 't8', 700);
    expect(me.engine.state.pending).toBe(0);

    me.up();
    await me.engine.poll();
    expect(me.engine.state).toMatchObject({ link: 'ok', canWrite: true });
  });

  it('a 400 is told once and not sent again', async () => {
    const s = server();
    const me = s.editor('me');
    me.fail(() => new ApiError('validation_failed', 400), { times: 3 });
    move(me, 't7', 300);
    await me.engine.settled();
    expect(me.writes()).toBe(1);
    expect(me.kinds()).toEqual(['error']);
    expect(me.engine.state).toMatchObject({ link: 'ok', failed: true, pending: 0 });
  });

  it('a 412 is read as somebody else being first', async () => {
    const s = server();
    const me = s.editor('me');
    const them = s.editor('them');
    rename(them.engine, them.engine.state.elements.t7!, '70');
    await them.engine.settled();
    me.fail(() => new ApiError('internal_error', 412));
    move(me, 't7', 300);
    await me.engine.settled();
    expect(s.element('t7')).toMatchObject({ x: 300, tableLabel: '70' });
    expect(me.kinds()).toEqual([]);
  });
});

describe('undo after the partner changed something', () => {
  const pair = () => {
    const s = server();
    return { s, me: s.editor('me'), them: s.editor('them') };
  };
  const theyDo = async (them: Editor, me: Editor, edit: () => void) => {
    await them.engine.poll();
    edit();
    await them.engine.settled();
    await me.engine.poll();
  };

  it.each(['polled', 'not polled yet'])(
    'reverts the latest own edit when they changed another property, %s',
    async (when) => {
      const { s, me, them } = pair();
      move(me, 't8', 700);
      move(me, 't7', 300);
      await me.engine.settled();
      await them.engine.poll();
      rename(them.engine, them.engine.state.elements.t7!, '70');
      await them.engine.settled();
      if (when === 'polled') await me.engine.poll();
      me.engine.undo();
      await me.engine.settled();
      expect(s.element('t7')).toMatchObject({ x: 200, tableLabel: '70' });
      expect(s.element('t8').x).toBe(700);
      expect(me.kinds()).toEqual([]);
    },
  );

  it('says it cannot, and reaches the older edit only on the next press', async () => {
    const { s, me, them } = pair();
    move(me, 't8', 700);
    move(me, 't7', 300);
    await me.engine.settled();
    await theyDo(them, me, () => move(them, 't7', 400));
    expect(me.engine.state.canUndo).toBe(true);
    me.engine.undo();
    await me.engine.settled();
    expect(me.kinds()).toEqual(['replay_conflict']);
    expect([s.element('t7').x, s.element('t8').x]).toEqual([400, 700]);
    me.engine.undo();
    await me.engine.settled();
    expect(s.element('t8').x).toBe(600);
  });

  it('takes back what is still its own of one step and says the rest stayed', async () => {
    const rect = server();
    const me = rect.editor('me');
    const them = rect.editor('them');
    reshape(me.engine, 't7', { type: 'rect' });
    await me.engine.settled();
    const before = rect.element('t7').seatCount;
    reshape(me.engine, 't7', { w: 240, seatCount: before + 2 });
    await me.engine.settled();
    await theyDo(them, me, () => reshape(them.engine, 't7', { seatCount: before - 2 }));
    me.engine.undo();
    await me.engine.settled();
    expect(rect.element('t7')).toMatchObject({ w: 200, seatCount: before - 2 });
    expect(me.notices).toMatchObject([{ kind: 'replay_conflict', partial: true }]);
  });

  it('says so for a redo as well', async () => {
    const { s, me, them } = pair();
    move(me, 't7', 300);
    me.engine.undo();
    await me.engine.settled();
    await theyDo(them, me, () => move(them, 't7', 400));
    me.engine.redo();
    await me.engine.settled();
    expect(me.kinds()).toEqual(['replay_conflict']);
    expect(s.element('t7').x).toBe(400);
  });

  it('does not fold a new nudge into a step they have touched', async () => {
    const { s, me, them } = pair();
    nudge(me.engine, ['t7'], 1, 0);
    await me.engine.settled();
    await theyDo(them, me, () => move(them, 't7', 400));
    nudge(me.engine, ['t7'], 1, 0);
    await me.engine.settled();
    me.engine.undo();
    await me.engine.settled();
    expect(s.element('t7').x).toBe(400);
    expect(me.kinds()).toEqual([]);
  });
});
