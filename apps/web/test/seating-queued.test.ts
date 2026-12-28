import { expect, it, vi } from 'vitest';
import { removeElements } from '../src/lib/floor/element-actions.js';
import { server, tick } from './floor-server.js';

it('releases the remaining declined guest while a table deletion is in flight', async () => {
  const srv = server();
  const me = srv.editor('me');
  me.engine.change(({ seats }) => {
    seats.g1 = { elementId: 't7', seatIndex: 0 };
    seats.g2 = { elementId: 't8', seatIndex: 0 };
  });
  await me.engine.settled();
  srv.decline('g1');
  srv.decline('g2');
  const { adapter } = me.engine;
  const send = adapter.removeElement;
  let finish!: () => void;
  const deletion = new Promise<void>((resolve) => {
    finish = resolve;
  });
  vi.spyOn(adapter, 'removeElement').mockImplementation(async (...args) => {
    await deletion;
    return send(...args);
  });
  removeElements(me.engine, ['t7']);
  await tick();
  expect(me.engine.state.assignments.g1?.seat).toBeNull();
  expect(srv.seat('g1')).not.toBeNull();
  await me.engine.releaseDeclined();
  finish();
  await me.engine.settled();
  expect(srv.element('t7').deleted).toBe(true);
  expect(srv.seat('g2')).toBeNull();
  expect(me.kinds()).toEqual([]);
});
