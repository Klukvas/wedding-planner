import type { ElementResultDto, FloorPayloadDto, VersionDto } from '@wp/core/contracts/floor';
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
  options: { versions: boolean },
): FloorAdapter {
  const event = `/weddings/${encodeURIComponent(weddingId)}/events/${encodeURIComponent(eventId)}`;
  const floor = `${event}/floor`;
  const seating = `${event}/seating`;
  const ifMatch = (revision: number) => ({ 'if-match': `"${revision}"` });
  const element = (id: string) => `${floor}/elements/${encodeURIComponent(id)}`;
  const rule = (id: string) => `${seating}/rules/${encodeURIComponent(id)}`;
  /** Everything the editor waits on is given up after a while, so that it can be asked again. */
  const call = <T>(path: string, options: ApiOptions = {}) =>
    api<T>(path, { ...options, signal: deadline() });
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
    createElement: (body) =>
      call<ElementResultDto>(`${floor}/elements`, {
        method: 'POST',
        body,
        keepalive: outlivesPage(body),
      }),
    updateElement: (id, revision, body) =>
      call(element(id), { method: 'PATCH', body, headers: ifMatch(revision), keepalive: true }),
    removeElement: (id, revision) =>
      call(element(id), { method: 'DELETE', headers: ifMatch(revision), keepalive: true }),
    restoreElement: (id, revision) =>
      call(`${element(id)}/restore`, {
        method: 'POST',
        headers: ifMatch(revision),
        keepalive: true,
      }),
    moveElements: (moves) =>
      call(`${floor}/elements/bulk`, {
        method: 'POST',
        body: { moves },
        keepalive: outlivesPage({ moves }),
      }),
    updatePlan: (revision, body) =>
      call(floor, {
        method: 'PATCH',
        body,
        headers: ifMatch(revision),
        keepalive: outlivesPage(body),
      }),
    seating: {
      batch: (ops, expectedRevision) => {
        const body = { ops, expectedRevision };
        return call(`${seating}/batch`, { method: 'POST', body, keepalive: outlivesPage(body) });
      },
      autoseat: (reseat) => api(`${seating}/autoseat`, { method: 'POST', body: { reseat } }),
      releaseDeclined: () => call(`${seating}/release-declined`, { method: 'POST', body: {} }),
      createRule: (body) => call(`${seating}/rules`, { method: 'POST', body }),
      updateRule: (ruleId, revision, body) =>
        call(rule(ruleId), { method: 'PATCH', body, headers: ifMatch(revision) }),
      removeRule: (ruleId, revision) =>
        call(rule(ruleId), { method: 'DELETE', headers: ifMatch(revision) }),
    },
    versions: options.versions
      ? {
          list: async () => (await api<{ versions: VersionDto[] }>(`${floor}/versions`)).versions,
          save: (name) => api(`${floor}/versions`, { method: 'POST', body: name ? { name } : {} }),
          preview: (id) => api(`${floor}/versions/${encodeURIComponent(id)}`),
          remove: (id) => api(`${floor}/versions/${encodeURIComponent(id)}`, { method: 'DELETE' }),
          restore: (id) =>
            api(`${floor}/versions/${encodeURIComponent(id)}/restore`, {
              method: 'POST',
              body: {},
            }),
        }
      : undefined,
  };
}
