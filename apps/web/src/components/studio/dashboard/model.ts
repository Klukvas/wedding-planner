import type { StudioDashboardDto, StudioWeddingRow } from '@wp/core/contracts/studio';

export const SORTS = ['date', 'name', 'answered', 'unseated', 'not_sent'] as const;
export type Sort = (typeof SORTS)[number];

export interface Filters {
  q: string;
  status: 'current' | 'archived';
  attention: boolean;
  sort: Sort;
  dir: 'asc' | 'desc';
  page: number;
}

export const DEFAULT_FILTERS: Filters = {
  q: '',
  status: 'current',
  attention: false,
  sort: 'date',
  dir: 'asc',
  page: 1,
};

export type Params = Record<string, string | string[] | undefined>;

export function parseFilters(params: Params): Filters {
  const one = (key: string) => (typeof params[key] === 'string' ? (params[key] as string) : '');
  const page = Number(one('page'));
  return {
    q: one('q').slice(0, 80),
    status: one('status') === 'archived' ? 'archived' : 'current',
    attention: one('attention') === 'true',
    sort: SORTS.find((sort) => sort === one('sort')) ?? 'date',
    dir: one('dir') === 'desc' ? 'desc' : 'asc',
    page: Number.isInteger(page) && page > 0 && page <= 10_000 ? page : 1,
  };
}

/** Only what differs from the default, so the plain address stays plain. */
export function queryOf(filters: Filters): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) {
    if (value !== DEFAULT_FILTERS[key as keyof Filters]) params.set(key, String(value));
  }
  return params.toString();
}

export const listPath = (studioId: string, filters: Filters) => {
  const query = queryOf(filters);
  return `/studios/${studioId}/weddings${query ? `?${query}` : ''}`;
};

export type Listing = StudioDashboardDto;

const DAY_MS = 86_400_000;
const at = (date: string) => Date.parse(`${date}T00:00:00Z`);

/** Days left to answer, counted from today in the wedding's own time zone. */
export function daysToDeadline(row: StudioWeddingRow): number | null {
  if (!row.rsvpDeadline) return null;
  return Math.round((at(row.rsvpDeadline) - at(row.date)) / DAY_MS) + row.daysLeft;
}

export type Stage =
  | { key: 'archived' | 'readOnly' | 'overLimit' | 'past' | 'preparing' | 'running' | 'lastMonth' }
  | { key: 'deadline'; days: number };

export function stageOf(row: StudioWeddingRow): Stage {
  if (row.status === 'archived') return { key: 'archived' };
  if (row.status === 'read_only') return { key: row.overPlanLimit ? 'overLimit' : 'readOnly' };
  if (row.daysLeft < 0) return { key: 'past' };
  const days = daysToDeadline(row);
  if (days !== null && days >= 0 && days <= 14) return { key: 'deadline', days };
  if (row.daysLeft <= 30) return { key: 'lastMonth' };
  return { key: row.households === 0 ? 'preparing' : 'running' };
}

export type NextStep =
  | { key: 'inviteCouple' }
  | { key: 'coupleWaiting' | 'addGuests' | 'remind' | 'done'; count?: number }
  | { key: 'send' | 'seat'; count: number };

/** The one thing most worth doing for this wedding now. */
export function nextStep(row: StudioWeddingRow): NextStep | null {
  if (row.status !== 'active' || row.daysLeft < 0) return null;
  if (!row.hasCouple) {
    return { key: row.coupleInvitePending ? 'coupleWaiting' : 'inviteCouple' };
  }
  if (row.households === 0) return { key: 'addGuests' };
  if (row.notSent > 0) return { key: 'send', count: row.notSent };
  if (row.attention.length > 0) return { key: 'remind' };
  if (row.unseated > 0) return { key: 'seat', count: row.unseated };
  return { key: 'done' };
}

export function stepHref(row: StudioWeddingRow, step: NextStep): string | null {
  const guests = `/app/w/${row.id}/guests`;
  switch (step.key) {
    case 'addGuests':
      return guests;
    case 'send':
      return `${guests}?filter=notSent`;
    case 'remind':
      return `${guests}?filter=pending`;
    case 'seat':
      return `${guests}?filter=noSeat`;
    default:
      return null;
  }
}
