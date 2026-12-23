/** Request and response contracts of the seating area. */
import { z } from 'zod';
import type { AutoseatResult } from '../seating/autoseat.js';
import type { SeatOp } from '../seating/history.js';
import type { Violation } from '../seating/rules.js';
import type { RuleMember, RuleType, SeatRef } from '../seating/types.js';
import { idSchema, versionSchema } from './common.js';
import type { RevisionDto } from './floor.js';

export const seatRefSchema = z.strictObject({
  elementId: idSchema,
  seatIndex: z.number().int().min(0).max(199),
});

export const seatingBatchSchema = z.strictObject({
  /** Reject the batch when the plan changed at all, e.g. when applying a proposal. */
  expectedRevision: versionSchema.optional(),
  ops: z
    .array(
      z.strictObject({
        guestId: idSchema,
        /** The seat the editor believes the guest has now. */
        expect: seatRefSchema.nullable(),
        to: seatRefSchema.nullable(),
      }),
    )
    .min(1)
    .max(1500)
    .refine((ops) => new Set(ops.map((o) => o.guestId)).size === ops.length, 'duplicate_guest'),
});

export const seatAtTableSchema = z
  .strictObject({
    elementId: idSchema,
    guestId: idSchema.optional(),
    /** The whole family sits together; declined members are left out. */
    householdId: idSchema.optional(),
    /** Where the editor believes the guests to be moved are now. */
    expected: z
      .array(z.strictObject({ guestId: idSchema, seat: seatRefSchema.nullable() }))
      .max(200)
      .refine((list) => new Set(list.map((e) => e.guestId)).size === list.length, 'duplicate_guest')
      .optional(),
  })
  .refine((v) => (v.guestId === undefined) !== (v.householdId === undefined), {
    message: 'guest_or_household',
  });

const memberSchema = z.union([
  z.strictObject({ guestId: idSchema }),
  z.strictObject({ householdId: idSchema }),
]);

export const ruleSchema = z.strictObject({
  type: z.enum(['apart', 'together']),
  members: z
    .array(memberSchema)
    .min(2)
    .max(50)
    .refine(
      (members) => new Set(members.map((m) => JSON.stringify(m))).size === members.length,
      'duplicate_member',
    ),
});

export const ruleParamsSchema = z.object({
  weddingId: idSchema,
  eventId: idSchema,
  ruleId: idSchema,
});

export const autoseatSchema = z.strictObject({ reseat: z.boolean().default(false) });

export type RsvpState = 'pending' | 'attending' | 'declined';

export interface SeatAssignmentDto {
  guestId: string;
  seat: SeatRef | null;
  /** Set while the guest is on the "lost their seat" list. */
  displacedFrom: { elementId: string; seatIndex: number; label: string | null } | null;
}

export interface RuleDto {
  id: string;
  type: RuleType;
  members: RuleMember[];
  deleted: boolean;
  /** If-Match value of this rule. */
  revision: number;
}

export interface SeatingResultDto extends RevisionDto {
  /** Current state of every guest the request touched. */
  assignments: SeatAssignmentDto[];
}

export interface ReleaseResultDto extends SeatingResultDto {
  released: number;
}

export interface RuleResultDto extends RevisionDto {
  rule: RuleDto;
}

export interface AutoseatProposalDto extends Pick<AutoseatResult, 'unseated' | 'unmet'> {
  /** Apply with the batch route, passing this as `expectedRevision`. */
  revision: number;
  ops: SeatOp[];
}

export interface ViolationsDto {
  revision: number;
  violations: Violation[];
}
