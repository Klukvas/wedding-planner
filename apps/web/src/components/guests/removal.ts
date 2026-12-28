import type { QueryClient } from '@tanstack/react-query';
import type {
  GuestListDto,
  GuestRemovalConfirmation,
  GuestRemovalImpact,
} from '@wp/core/contracts/guests';
import { ApiError } from '../../lib/api/error';
import { refreshDayPlan, uncertainResult } from '../../lib/query/day-plan';

type ReadList = () => Promise<GuestListDto | null>;

/** No reply, or one that may follow work already done here or in another tab. */
const unsure = (error: unknown): error is ApiError =>
  error instanceof ApiError && (error.status === 404 || uncertainResult(error));

/** Which of these households or guests are not in the list. */
const absent = (list: GuestListDto, ids: readonly string[]) => {
  const listed = new Set(
    list.households.flatMap((h) => [h.id, ...h.guests.map((guest) => guest.id)]),
  );
  return ids.filter((id) => !listed.has(id));
};

/** Deletes; a failed reply still counts as done once the list has none of them. */
export async function deleteOnce(
  { client, weddingId }: { client: QueryClient; weddingId: string },
  ids: readonly string[],
  send: () => Promise<unknown>,
  readList: ReadList,
  householdId?: string,
): Promise<void> {
  let failure: ApiError | undefined;
  try {
    await send();
  } catch (error) {
    if (!unsure(error)) throw error;
    failure = error;
  }
  // The server may have erased copies even if the guest list cannot be read.
  await refreshDayPlan(client, weddingId);
  if (!failure) return;
  const list = await readList();
  if (!list) throw failure;
  const missing = absent(list, ids);
  if (missing.length === ids.length) return;
  // A bulk delete is atomic. Rebase the editor before asking about a smaller selection.
  const household = householdId && list.households.find((h) => h.id === householdId);
  if (household && missing.length) throw new ApiError('stale_version', 409, { household });
  throw failure;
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

export function removedPeople<T extends { id?: string }>(
  before: readonly T[],
  after: readonly T[],
) {
  const kept = new Set(after.map((g) => g.id));
  return before.filter((g): g is T & { id: string } => Boolean(g.id && !kept.has(g.id)));
}

/** A confirmation for a previous selection cannot authorize a different removal. */
export function confirmedSelection(ids: readonly string[], approved?: readonly string[]) {
  if (!approved || approved.length !== ids.length) return false;
  const seen = new Set(approved);
  return ids.every((id) => seen.delete(id));
}

export function confirmRemoval(impact: GuestRemovalImpact): GuestRemovalConfirmation {
  return {
    confirm: true,
    confirmedGuestIds: impact.guestIds,
    confirmedDayContacts: impact.dayContacts,
    confirmedSeats: impact.seats,
    confirmedDietaryNotes: impact.dietaryNotes,
  };
}
