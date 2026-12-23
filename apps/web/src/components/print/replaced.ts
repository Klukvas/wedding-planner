import type { ExportDto } from '@wp/core/contracts/print';

const sameAsked = (a: ExportDto, b: ExportDto) =>
  a.kind === b.kind &&
  a.eventId === b.eventId &&
  a.locale === b.locale &&
  a.paper === b.paper &&
  a.names === b.names &&
  a.allergyNames === b.allergyNames &&
  a.containsSensitive === b.containsSensitive;

/** Whether a later request for the same file is under way or done, so this one needs no new one. */
export const replaced = (item: ExportDto, all: readonly ExportDto[]): boolean =>
  all.some(
    (other) =>
      other.createdAt > item.createdAt &&
      other.status !== 'failed' &&
      !other.expired &&
      sameAsked(item, other),
  );
