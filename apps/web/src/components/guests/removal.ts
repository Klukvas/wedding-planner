import type { GuestListDto } from '@wp/core/contracts/guests';
import { ApiError } from '../../lib/api/error';

type ReadList = () => Promise<GuestListDto | null>;

/** No reply, or one that may follow work already done here or in another tab. */
const unsure = (error: unknown): error is ApiError =>
  error instanceof ApiError && (error.status === 0 || error.status === 404 || error.status >= 500);

/** Which of these households or guests are not in the list. */
const absent = (list: GuestListDto, ids: readonly string[]) => {
  const listed = new Set(
    list.households.flatMap((h) => [h.id, ...h.guests.map((guest) => guest.id)]),
  );
  return ids.filter((id) => !listed.has(id));
};

/** Deletes; a failed reply still counts as done once the list has none of them. */
export async function deleteOnce(
  ids: readonly string[],
  send: () => Promise<unknown>,
  readList: ReadList,
): Promise<void> {
  try {
    await send();
  } catch (error) {
    if (!unsure(error)) throw error;
    const list = await readList();
    if (!list || absent(list, ids).length < ids.length) throw error;
  }
}

/** Brings households or guests back; those already back are not a failure. */
export async function restoreMissing(
  ids: readonly string[],
  send: (ids: readonly string[]) => Promise<unknown>,
  readList: ReadList,
): Promise<void> {
  try {
    await send(ids);
  } catch (error) {
    if (!unsure(error)) throw error;
    const list = await readList();
    if (!list) throw error;
    const missing = absent(list, ids);
    if (missing.length === 0) return;
    // One restored elsewhere makes the server refuse the whole set, so ask for the rest.
    if (error.status !== 404 || missing.length === ids.length) throw error;
    await send(missing);
  }
}

/** A toast button can be hit twice while the toast is still leaving. */
export function once(run: () => void): () => void {
  let done = false;
  return () => {
    if (done) return;
    done = true;
    run();
  };
}
