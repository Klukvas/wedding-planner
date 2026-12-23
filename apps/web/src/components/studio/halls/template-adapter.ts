/**
 * A hall template behind the floor editor. A template has no element ids, revisions or partial
 * writes, so they live here and every change saves the whole hall, on top of the revision it
 * last saw.
 */
import type { ElementDto, FloorPayloadDto, PlanDto } from '@wp/core/contracts/floor';
import type { HallDto, HallElement } from '@wp/core/contracts/halls';
import { DEFAULT_PARAMS, isTableType } from '@wp/core/floor';
import { ApiError } from '../../../lib/api/error';
import type { FloorAdapter } from '../../../lib/floor/adapter';

export interface TemplateBody {
  widthCm: number;
  heightCm: number;
  gridCm: number;
  elements: HallElement[];
}

interface State {
  plan: PlanDto;
  elements: Map<string, ElementDto>;
}

const copy = ({ plan, elements }: State): State => ({ plan, elements: new Map(elements) });

/** Key order is not part of a shape: the database hands JSON back in its own. */
const canonical = (value: unknown): string =>
  JSON.stringify(value, (_, item: unknown) =>
    item && typeof item === 'object' && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b)))
      : item,
  );

const holds = ({ widthCm, heightCm, gridCm, elements }: HallDto, body: TemplateBody) =>
  canonical({ widthCm, heightCm, gridCm, elements }) === canonical(body);

const hallNow = (error: unknown): HallDto | undefined =>
  error instanceof ApiError && error.code === 'stale_version'
    ? (error.details as { hall?: HallDto } | undefined)?.hall
    : undefined;

const bodyOf = ({ plan, elements }: State): TemplateBody => ({
  widthCm: plan.widthCm,
  heightCm: plan.heightCm,
  gridCm: plan.gridCm,
  elements: [...elements.values()]
    .filter((element) => !element.deleted)
    .map(({ id: _, revision: __, deleted: ___, ...element }) => element),
});

export interface TemplateOptions {
  canWrite: boolean;
  save: (body: TemplateBody, revision: number) => Promise<{ revision: number }>;
  /**
   * Somebody else changed the hall. The adapter sends nothing from now on: the owner of the
   * editor builds a new one from what is there.
   */
  onConflict: (theirs: HallDto) => void;
}

export function templateFloorAdapter(
  hall: HallDto,
  { canWrite, save, onConflict }: TemplateOptions,
): FloorAdapter & { initial: FloorPayloadDto } {
  let current: State = {
    plan: {
      id: hall.id,
      eventId: hall.id,
      widthCm: hall.widthCm,
      heightCm: hall.heightCm,
      gridCm: hall.gridCm,
      revision: 1,
      settingsRevision: 1,
    },
    elements: new Map(
      // The same ids on the server and in the browser, sorting in the stored order: the drawing
      // breaks ties by id, and a random one would make the two renders differ.
      hall.elements.map((element, index) => {
        const id = `stored-${String(index).padStart(4, '0')}`;
        return [id, { ...element, id, revision: 1, deleted: false }];
      }),
    ),
  };
  let confirmed = copy(current);
  let queued: Promise<void> | null = null;
  let tail: Promise<unknown> = Promise.resolve();
  let failures = 0;
  let failure: unknown;
  let saved = hall.revision;
  /** Sent, and never answered: it may have arrived. */
  let unanswered: TemplateBody | null = null;
  let outdated = false;

  const send = async (body: TemplateBody): Promise<void> => {
    if (outdated) return;
    try {
      saved = (await save(body, saved)).revision;
    } catch (error) {
      const theirs = hallNow(error);
      if (!theirs) {
        if (error instanceof ApiError && error.code === 'network') unanswered = body;
        throw error;
      }
      // Our own earlier request arrived and only its reply was lost.
      if (unanswered && holds(theirs, unanswered)) {
        unanswered = null;
        saved = theirs.revision;
        return send(body);
      }
      if (holds(theirs, body)) saved = theirs.revision;
      else {
        outdated = true;
        onConflict(theirs);
      }
    }
    unanswered = null;
  };

  /** Saves in turn; changes made while one is on its way share the next. */
  const persist = (): Promise<void> => {
    if (queued) return queued;
    const born = failures;
    const next = tail.then(async () => {
      queued = null;
      // Its change was rolled back together with the refused one.
      if (born !== failures) throw failure;
      const sent = copy(current);
      try {
        await send(bodyOf(sent));
        confirmed = sent;
      } catch (error) {
        failures += 1;
        failure = error;
        current = copy(confirmed);
        throw error;
      }
    });
    queued = next;
    tail = next.catch(() => {});
    return next;
  };

  const touch = () => {
    const previousRevision = current.plan.revision;
    current.plan = { ...current.plan, revision: previousRevision + 1 };
    return { previousRevision, revision: previousRevision + 1 };
  };

  const write = (id: string, patch: Partial<ElementDto>) => {
    const element = current.elements.get(id)!;
    const next = { ...element, ...patch, id, revision: element.revision + 1 };
    current.elements.set(id, next);
    return next;
  };

  const elementResult = async (id: string, patch: Partial<ElementDto>) => {
    const element = write(id, patch);
    const revisions = touch();
    await persist();
    return { element, assignments: [], ...revisions };
  };

  const payload = (): FloorPayloadDto => {
    const elements = [...current.elements.values()].filter((element) => !element.deleted);
    return {
      plan: current.plan,
      elements,
      guests: [],
      households: [],
      assignments: [],
      rules: [],
      limits: {
        maxTables: null,
        tables: elements.filter((element) => isTableType(element.type)).length,
        readOnlyElementIds: [],
        seatingRules: false,
        autoseat: false,
      },
      canWrite,
    };
  };

  return {
    initial: payload(),
    load: async () => payload(),
    ensure: async () => payload(),
    changes: async () => ({
      revision: current.plan.revision,
      plan: current.plan,
      elements: [],
      assignments: [],
      rules: [],
      declinedSeated: [],
    }),
    createElement: async (body) => {
      current.elements.set(body.id, {
        rotation: 0,
        w: 0,
        h: 0,
        shapeParams: { ...DEFAULT_PARAMS[body.type] },
        seatCount: 0,
        tableLabel: null,
        text: null,
        locked: false,
        zIndex: 0,
        ...(body as Partial<ElementDto> & Pick<ElementDto, 'id' | 'type' | 'x' | 'y'>),
        revision: 0,
        deleted: false,
      });
      return elementResult(body.id, {});
    },
    updateElement: (id, _revision, patch) => {
      const element = current.elements.get(id)!;
      const retyped = patch.type !== undefined && patch.type !== element.type;
      return elementResult(id, {
        ...(retyped ? { shapeParams: { ...DEFAULT_PARAMS[patch.type!] } } : null),
        ...(patch as Partial<ElementDto>),
      });
    },
    removeElement: (id) => elementResult(id, { deleted: true }),
    restoreElement: (id) => elementResult(id, { deleted: false }),
    moveElements: async (moves) => {
      const elements = moves.map(({ id, x, y, rotation }) =>
        write(id, { x, y, ...(rotation === undefined ? null : { rotation }) }),
      );
      const revisions = touch();
      await persist();
      return { elements, ...revisions };
    },
    updatePlan: async (_revision, patch) => {
      const { previousRevision } = touch();
      current.plan = {
        ...current.plan,
        ...(patch as Partial<PlanDto>),
        settingsRevision: current.plan.settingsRevision + 1,
      };
      const plan = current.plan;
      await persist();
      return { previousRevision, plan, outOfHall: [] };
    },
  };
}
