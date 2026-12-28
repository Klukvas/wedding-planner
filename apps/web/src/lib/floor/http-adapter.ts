import type { ElementResultDto, FloorPayloadDto, VersionDto } from '@wp/core/contracts/floor';
import { EXPECTED_USER_HEADER } from '@wp/core/http';
import { api, type ApiOptions } from '../api/client';
import { ApiError } from '../api/error';
import type { FloorAdapter } from './adapter';
import { deadline } from './failure';

/**
 * Browsers allow 64 KB for all requests that outlive the page together. A bigger body is sent
 * without, or it would fail as offline every time.
 */
const KEEPALIVE_BYTES = 60_000;

const outlivesPage = (body: unknown): boolean =>
  new TextEncoder().encode(JSON.stringify(body)).length < KEEPALIVE_BYTES;

/** The floor plan of one event of a wedding. */
export function weddingFloorAdapter(
  weddingId: string,
  eventId: string,
  { versions, userId }: { versions: boolean; userId: string },
): FloorAdapter {
  const event = `/weddings/${encodeURIComponent(weddingId)}/events/${encodeURIComponent(eventId)}`;
  const floor = `${event}/floor`;
  const seating = `${event}/seating`;
  const ifMatch = (revision: number) => ({ 'if-match': `"${revision}"` });
  const element = (id: string) => `${floor}/elements/${encodeURIComponent(id)}`;
  const rule = (id: string) => `${seating}/rules/${encodeURIComponent(id)}`;
  const request = <T>(path: string, options: ApiOptions = {}) =>
    api<T>(path, {
      ...options,
      headers: { ...options.headers, [EXPECTED_USER_HEADER]: userId },
    });
  /** Everything the editor waits on is given up after a while, so that it can be asked again. */
  const call = <T>(path: string, options: ApiOptions = {}) =>
    request<T>(path, { ...options, signal: deadline() });
  const write = <T>(path: string, options: ApiOptions) =>
    call<T>(path, { ...options, keepalive: outlivesPage(options.body) });
  return {
    async load() {
      try {
        return await call<FloorPayloadDto>(floor);
      } catch (error) {
        if (error instanceof ApiError && error.status === 404) return null;
        throw error;
      }
    },
    ensure: (size) => call(floor, { method: 'PUT', body: size }),
    changes: (since) => call(`${floor}/changes?since=${since}`),
    createElement: (body) => write<ElementResultDto>(`${floor}/elements`, { method: 'POST', body }),
    updateElement: (id, revision, body) =>
      write(element(id), { method: 'PATCH', body, headers: ifMatch(revision) }),
    removeElement: (id, revision) =>
      write(element(id), { method: 'DELETE', headers: ifMatch(revision) }),
    restoreElement: (id, revision) =>
      write(`${element(id)}/restore`, { method: 'POST', headers: ifMatch(revision) }),
    moveElements: (moves) => write(`${floor}/elements/bulk`, { method: 'POST', body: { moves } }),
    updatePlan: (revision, body) =>
      write(floor, { method: 'PATCH', body, headers: ifMatch(revision) }),
    seating: {
      batch: (ops, expectedRevision) =>
        write(`${seating}/batch`, { method: 'POST', body: { ops, expectedRevision } }),
      autoseat: (reseat) => request(`${seating}/autoseat`, { method: 'POST', body: { reseat } }),
      releaseDeclined: () => call(`${seating}/release-declined`, { method: 'POST', body: {} }),
      createRule: (body) => call(`${seating}/rules`, { method: 'POST', body }),
      updateRule: (ruleId, revision, body) =>
        call(rule(ruleId), { method: 'PATCH', body, headers: ifMatch(revision) }),
      removeRule: (ruleId, revision) =>
        call(rule(ruleId), { method: 'DELETE', headers: ifMatch(revision) }),
    },
    versions: versions
      ? {
          list: async () =>
            (await request<{ versions: VersionDto[] }>(`${floor}/versions`)).versions,
          save: (name) =>
            request(`${floor}/versions`, { method: 'POST', body: name ? { name } : {} }),
          preview: (id) => request(`${floor}/versions/${encodeURIComponent(id)}`),
          remove: (id) =>
            request(`${floor}/versions/${encodeURIComponent(id)}`, { method: 'DELETE' }),
          restore: (id) =>
            request(`${floor}/versions/${encodeURIComponent(id)}/restore`, {
              method: 'POST',
              body: {},
            }),
        }
      : undefined,
  };
}
