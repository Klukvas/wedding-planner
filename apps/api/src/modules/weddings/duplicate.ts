/** A new wedding modelled on another one of the same studio. */
import type { duplicateWeddingSchema } from '@wp/core/contracts/studio';
import { addDays, fromDbDate, toDbDate } from '@wp/core/time';
import { randomPublicId } from '@wp/core/tokens';
import { Prisma, type Wedding } from '@wp/db';
import type { z } from 'zod';
import type { Tx } from '../../infra/transaction.js';
import { createPlanFrom, fromFloorElement } from '../halls/template.js';

const DAY_MS = 86_400_000;

const jsonOrNull = (value: Prisma.JsonValue) => value ?? Prisma.DbNull;

/** Events keep their distance to the wedding day. */
export async function copyWedding(
  tx: Tx,
  source: Wedding,
  userId: string,
  input: z.output<typeof duplicateWeddingSchema>,
): Promise<Wedding> {
  const shift = (toDbDate(input.date).getTime() - source.date.getTime()) / DAY_MS;
  const moved = (date: Date) => toDbDate(addDays(fromDbDate(date), shift));
  const created = await tx.wedding.create({
    data: {
      partner1Name: input.partner1Name,
      partner2Name: input.partner2Name,
      date: toDbDate(input.date),
      city: source.city,
      timezone: source.timezone,
      currency: source.currency,
      locales: source.locales,
      defaultLocale: source.defaultLocale,
      finderEnabled: source.finderEnabled,
      finderDaysBefore: source.finderDaysBefore,
      finderDaysAfter: source.finderDaysAfter,
      publicId: randomPublicId(),
      finderSlug: randomPublicId(),
      createdByUserId: userId,
    },
  });

  const events = await tx.event.findMany({
    where: { weddingId: source.id },
    orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
    include: {
      menuOptions: { where: { deletedAt: null }, orderBy: { sortOrder: 'asc' } },
      floorPlan: { include: { elements: { where: { deletedAt: null } } } },
    },
  });
  for (const event of events) {
    const { id: _, createdAt: __, updatedAt: ___, menuOptions, floorPlan, ...fields } = event;
    const copy = await tx.event.create({
      data: {
        ...fields,
        weddingId: created.id,
        date: moved(event.date),
        title: jsonOrNull(event.title),
        dressCode: jsonOrNull(event.dressCode),
        description: jsonOrNull(event.description),
      },
    });
    if (menuOptions.length > 0) {
      await tx.menuOption.createMany({
        data: menuOptions.map((option) => ({
          weddingId: created.id,
          eventId: copy.id,
          label: option.label as Prisma.InputJsonValue,
          description: jsonOrNull(option.description),
          kind: option.kind,
          isChildMenu: option.isChildMenu,
          sortOrder: option.sortOrder,
        })),
      });
    }
    if (floorPlan) {
      await createPlanFrom(
        tx,
        { weddingId: created.id, eventId: copy.id },
        { ...floorPlan, elements: floorPlan.elements.map(fromFloorElement) },
      );
    }
  }

  const site = await tx.weddingSite.findUnique({ where: { weddingId: source.id } });
  if (site) {
    // The design only: stories, photos and gift details belong to the other couple.
    await tx.weddingSite.create({
      data: {
        weddingId: created.id,
        templateKey: site.templateKey,
        tokens: site.tokens as Prisma.InputJsonValue,
        envelopeEnabled: site.envelopeEnabled,
      },
    });
  }
  return created;
}
