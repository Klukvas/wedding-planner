import type { ElementDto, PlanDto } from '@wp/core/contracts/floor';
import type { RuleDto, SeatAssignmentDto } from '@wp/core/contracts/seating';
import { paramsOf, readHallParts, type ShapeParams } from '@wp/core/floor';
import type {
  FloorElement,
  FloorPlan,
  SeatAssignment,
  SeatingRule,
  SeatingRuleMember,
} from '@wp/db';

export const toPlanDto = (plan: FloorPlan): PlanDto => ({
  id: plan.id,
  eventId: plan.eventId,
  widthCm: plan.widthCm,
  heightCm: plan.heightCm,
  gridCm: plan.gridCm,
  parts: readHallParts(plan.parts),
  revision: plan.revision,
  settingsRevision: plan.settingsRevision,
});

export const toElementDto = (row: FloorElement): ElementDto => ({
  id: row.id,
  type: row.type,
  x: row.x,
  y: row.y,
  rotation: row.rotation,
  w: row.w,
  h: row.h,
  shapeParams: paramsOf({ type: row.type, shapeParams: row.shapeParams as ShapeParams }),
  seatCount: row.seatCount,
  tableLabel: row.tableLabel,
  text: row.text,
  locked: row.locked,
  zIndex: row.zIndex,
  revision: row.revision,
  deleted: row.deletedAt !== null,
});

export const toAssignmentDto = (row: SeatAssignment): SeatAssignmentDto => ({
  guestId: row.guestId,
  seat: row.elementId === null ? null : { elementId: row.elementId, seatIndex: row.seatIndex! },
  displacedFrom:
    row.displacedFromElementId === null
      ? null
      : {
          elementId: row.displacedFromElementId,
          seatIndex: row.displacedFromSeatIndex!,
          label: row.displacedFromLabel,
        },
});

export const toRuleDto = (row: SeatingRule & { members: SeatingRuleMember[] }): RuleDto => ({
  id: row.id,
  type: row.type,
  members: [...row.members]
    .sort((a, b) => (a.id < b.id ? -1 : 1))
    .map((m) => (m.guestId ? { guestId: m.guestId } : { householdId: m.householdId! })),
  deleted: row.deletedAt !== null,
  revision: row.revision,
});
