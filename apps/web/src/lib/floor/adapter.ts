/**
 * Where the editor keeps its data. The wedding plan talks to the API; a studio hall template can
 * implement the same element operations without `seating`, and the guest UI disappears.
 */
import type {
  BulkMoveResultDto,
  createElementSchema,
  ElementResultDto,
  FloorChangesDto,
  FloorPayloadDto,
  patchElementSchema,
  patchPlanSchema,
  PlanResultDto,
  RestoreResultDto,
  VersionDto,
  VersionPreviewDto,
} from '@wp/core/contracts/floor';
import type {
  AutoseatProposalDto,
  RuleResultDto,
  SeatingResultDto,
} from '@wp/core/contracts/seating';
import type { RuleMember, RuleType, SeatOp } from '@wp/core/seating';
import type { z } from 'zod';

/** The id is chosen by the editor, so that a repeated create finds the element it made. */
export type ElementDraft = Omit<z.input<typeof createElementSchema>, 'id'>;
export type CreateElementBody = ElementDraft & { id: string };
export type ElementPatch = z.input<typeof patchElementSchema>;
export type PlanPatch = z.input<typeof patchPlanSchema>;

export interface MoveBody {
  id: string;
  revision: number;
  x: number;
  y: number;
  rotation?: number;
}

export interface RuleBody {
  type: RuleType;
  members: RuleMember[];
}

export interface SeatingAdapter {
  batch(ops: SeatOp[], expectedRevision?: number): Promise<SeatingResultDto>;
  autoseat(reseat: boolean): Promise<AutoseatProposalDto>;
  releaseDeclined(): Promise<SeatingResultDto>;
  createRule(body: RuleBody): Promise<RuleResultDto>;
  updateRule(ruleId: string, revision: number, body: RuleBody): Promise<RuleResultDto>;
  removeRule(ruleId: string, revision: number): Promise<unknown>;
}

export interface VersionsAdapter {
  list(): Promise<VersionDto[]>;
  save(name?: string): Promise<VersionDto>;
  preview(versionId: string): Promise<VersionPreviewDto>;
  restore(versionId: string): Promise<RestoreResultDto>;
  remove(versionId: string): Promise<unknown>;
}

export interface FloorAdapter {
  /** Null while there is no plan yet. */
  load(): Promise<FloorPayloadDto | null>;
  ensure(size: { widthCm?: number; heightCm?: number; gridCm?: number }): Promise<FloorPayloadDto>;
  changes(since: number): Promise<FloorChangesDto>;
  createElement(body: CreateElementBody): Promise<ElementResultDto>;
  updateElement(id: string, revision: number, patch: ElementPatch): Promise<ElementResultDto>;
  removeElement(id: string, revision: number): Promise<ElementResultDto>;
  restoreElement(id: string, revision: number): Promise<ElementResultDto>;
  moveElements(moves: MoveBody[]): Promise<BulkMoveResultDto>;
  updatePlan(settingsRevision: number, patch: PlanPatch): Promise<PlanResultDto>;
  seating?: SeatingAdapter;
  versions?: VersionsAdapter;
}
