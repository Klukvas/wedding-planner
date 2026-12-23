import type { LocalDate, Reminder } from '@wp/core/time';
import type { Prisma } from '@wp/db';

/** A moved deadline is a new key: the household is reminded about the new date. */
export const reminderKey = (householdId: string, deadline: LocalDate, reminder: Reminder) =>
  `reminder:${householdId}:${deadline}:${reminder.daysBefore}`;

/**
 * After a split or a merge the address that was already reminded sits under another household;
 * the sent keys follow it, so it is not written to twice.
 */
export async function carryReminders(
  tx: Prisma.TransactionClient,
  fromId: string,
  toId: string,
): Promise<void> {
  const from = `reminder:${fromId}:`;
  const sent = await tx.notificationLog.findMany({
    where: { key: { startsWith: from }, status: 'sent' },
  });
  await tx.notificationLog.createMany({
    data: sent.map(({ id: _id, key, ...row }) => ({
      ...row,
      key: `reminder:${toId}:${key.slice(from.length)}`,
    })),
    skipDuplicates: true,
  });
}
