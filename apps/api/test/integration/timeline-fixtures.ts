import type { SharePreviewDto } from '@wp/core/contracts/timeline';
import { ok } from './fixtures.js';
import type { Client } from './harness.js';

export async function reviewed(client: Client, path: string, draft: object) {
  const { fingerprint } = await ok(client.post<SharePreviewDto>(path + '/preview', draft));
  return { ...draft, fingerprint, requestId: crypto.randomUUID() };
}
