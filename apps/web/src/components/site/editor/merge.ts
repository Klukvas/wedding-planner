/** How unsaved edits are laid over what the server holds, and over what a partner saved meanwhile. */
import { LOCALES } from '@wp/config/locales';
import type {
  InvitationTexts,
  SiteContent,
  SiteEditorDto,
  SiteUpdateInput,
} from '@wp/core/contracts/site';

export type Patch = Omit<SiteUpdateInput, 'version'>;

/** The editor's picture of the invitation while changes are still on their way. */
export function applyPatch(server: SiteEditorDto, patch: Patch): SiteEditorDto {
  const slots = { ...server.media.slots };
  for (const [slot, id] of Object.entries(patch.slots ?? {})) {
    if (id === null) delete slots[slot as keyof typeof slots];
  }
  const byId = new Map(server.media.gallery.map((image) => [image.id, image]));
  const gallery = patch.gallery
    ? patch.gallery.flatMap(({ id, alt }) => {
        const image = byId.get(id);
        return image ? [{ ...image, alt }] : [];
      })
    : server.media.gallery;
  return {
    ...server,
    templateKey: patch.templateKey ?? server.templateKey,
    tokens: patch.tokens ?? server.tokens,
    content: (patch.content as SiteContent | undefined) ?? server.content,
    sections: patch.sections ?? server.sections,
    dressColors: patch.dressColors ?? server.dressColors,
    gift: patch.gift === undefined ? server.gift : (patch.gift as SiteEditorDto['gift']),
    photoAlbumUrl: patch.photoAlbumUrl === undefined ? server.photoAlbumUrl : patch.photoAlbumUrl,
    envelopeEnabled: patch.envelopeEnabled ?? server.envelopeEnabled,
    media: { slots, gallery },
  };
}

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/**
 * Texts are saved as one object, so a partner's edit in another field must be carried over:
 * only the fields changed here since `base` replace what is on the server now.
 */
export function mergeContent(
  base: SiteContent,
  theirs: SiteContent,
  mine: SiteContent,
): SiteContent {
  const out: SiteContent = {};
  for (const locale of LOCALES) {
    const before = (base[locale] ?? {}) as Record<string, unknown>;
    const now = (mine[locale] ?? {}) as Record<string, unknown>;
    const merged: Record<string, unknown> = { ...(theirs[locale] ?? {}) };
    for (const key of new Set([...Object.keys(before), ...Object.keys(now)])) {
      if (!same(before[key], now[key])) merged[key] = now[key] ?? '';
    }
    if (Object.keys(merged).length) out[locale] = merged as InvitationTexts;
  }
  return out;
}

export function rebase(base: SiteEditorDto, theirs: SiteEditorDto, mine: Patch): Patch {
  return mine.content
    ? { ...mine, content: mergeContent(base.content, theirs.content, mine.content as SiteContent) }
    : mine;
}
