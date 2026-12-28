import { MutationObserver, QueryClient } from '@tanstack/react-query';
import { expect, it, vi } from 'vitest';
import { dialogSave } from '../src/components/timeline/dialog-save.js';

function delayed() {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const reply = new Promise<void>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { reply, resolve, reject };
}

it('keeps a write locked even if the mutation observer is reset before the reply', async () => {
  const client = new QueryClient();
  const first = delayed();
  const mutation = new MutationObserver(client, { mutationFn: () => first.reply });
  const saving = vi.fn();
  const dialog = dialogSave(saving);
  const close = vi.fn();
  const failure = vi.fn();
  const write = vi.fn(() => mutation.mutate(undefined));
  const pending = dialog.run(write, close, failure);
  mutation.reset();
  expect(mutation.getCurrentResult().isPending).toBe(false);
  expect(dialog.busy()).toBe(true);
  await dialog.run(write, close, failure);
  expect(write).toHaveBeenCalledTimes(1);
  expect(close).not.toHaveBeenCalled();
  first.resolve();
  await pending;
  expect(close).toHaveBeenCalledTimes(1);
  expect(failure).not.toHaveBeenCalled();
  expect(saving.mock.calls).toEqual([[true], [false]]);
  client.clear();
});

it.each(['success', 'failure'])('ignores a late %s while a new draft is saving', async (result) => {
  const first = delayed();
  const second = delayed();
  const saving = vi.fn();
  const dialog = dialogSave(saving);
  const close = vi.fn();
  const changeDraft = vi.fn();
  const old = dialog.run(() => first.reply, close, changeDraft);
  dialog.discard();
  const current = dialog.run(() => second.reply, close, changeDraft);
  if (result === 'success') first.resolve();
  else first.reject(new Error('stale_version'));
  await old;
  expect(close).not.toHaveBeenCalled();
  expect(changeDraft).not.toHaveBeenCalled();
  expect(dialog.busy()).toBe(true);
  expect(saving).not.toHaveBeenCalledWith(false);
  second.resolve();
  await current;
  expect(close).toHaveBeenCalledTimes(1);
  expect(dialog.busy()).toBe(false);
});

it('ignores a selector change until the delayed reply of the save arrives', async () => {
  const reply = delayed();
  const dialog = dialogSave(vi.fn());
  const choose = vi.fn();
  const select = dialog.idle(choose);
  const saving = dialog.run(() => reply.reply, vi.fn(), vi.fn());
  select('other-event');
  expect(choose).not.toHaveBeenCalled();
  reply.resolve();
  await saving;
  select('other-event');
  expect(choose).toHaveBeenCalledExactlyOnceWith('other-event');
});
