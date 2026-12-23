import type { ElementResultDto, FloorPayloadDto, VersionDto } from '@wp/core/contracts/floor';
import { api } from '../api/client';
import { ApiError } from '../api/error';
import type { FloorAdapter } from './adapter';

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
  return {
    async load() {
      try {
        return await api<FloorPayloadDto>(floor);
      } catch (error) {
        if (error instanceof ApiError && error.status === 404) return null;
        throw error;
      }
    },
    ensure: (size) => api(floor, { method: 'PUT', body: size }),
    changes: (since) => api(`${floor}/changes?since=${since}`),
    createElement: (body) => api<ElementResultDto>(`${floor}/elements`, { method: 'POST', body }),
    updateElement: (id, revision, body) =>
      api(element(id), { method: 'PATCH', body, headers: ifMatch(revision), keepalive: true }),
    removeElement: (id, revision) =>
      api(element(id), { method: 'DELETE', headers: ifMatch(revision), keepalive: true }),
    restoreElement: (id, revision) =>
      api(`${element(id)}/restore`, { method: 'POST', headers: ifMatch(revision) }),
    moveElements: (moves) =>
      api(`${floor}/elements/bulk`, { method: 'POST', body: { moves }, keepalive: true }),
    updatePlan: (revision, body) =>
      api(floor, { method: 'PATCH', body, headers: ifMatch(revision) }),
    seating: {
      batch: (ops, expectedRevision) =>
        api(`${seating}/batch`, { method: 'POST', body: { ops, expectedRevision } }),
      autoseat: (reseat) => api(`${seating}/autoseat`, { method: 'POST', body: { reseat } }),
      releaseDeclined: () => api(`${seating}/release-declined`, { method: 'POST', body: {} }),
      createRule: (body) => api(`${seating}/rules`, { method: 'POST', body }),
      updateRule: (ruleId, revision, body) =>
        api(rule(ruleId), { method: 'PATCH', body, headers: ifMatch(revision) }),
      removeRule: (ruleId, revision) =>
        api(rule(ruleId), { method: 'DELETE', headers: ifMatch(revision) }),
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
