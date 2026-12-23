import { getBrand } from '@wp/config/brand';
import { getFeatures } from '@wp/config/features';
import { LOCALES, type Locale } from '@wp/config/locales';
import type { SiteEditorDto } from '@wp/core/contracts/site';
import { getLocale, getMessages } from 'next-intl/server';
import type { PreviewMessages } from '@/components/site/editor/device-preview';
import { InvitationEditor } from '@/components/site/editor/invitation-editor';
import { apiGet } from '@/lib/server/api';
import { requireWedding } from '@/lib/server/session';
import { UntilReady } from '@/components/ui/until-ready';

/** The preview speaks every language of the wedding, whatever language the cabinet is in. */
async function previewMessages(): Promise<PreviewMessages> {
  const entries = await Promise.all(
    LOCALES.map(async (locale) => {
      const all = await getMessages({ locale });
      return [locale, { invitation: all.invitation, site: all.site }] as const;
    }),
  );
  return Object.fromEntries(entries) as PreviewMessages;
}

export default async function InvitationEditorPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const wedding = await requireWedding((await params).id);
  const [site, messages, uiLocale] = await Promise.all([
    apiGet<SiteEditorDto>(`/weddings/${wedding.id}/site`),
    previewMessages(),
    getLocale(),
  ]);
  return (
    <UntilReady>
      <InvitationEditor
        weddingId={wedding.id}
        initial={site}
        canWrite={wedding.access.invitation?.write ?? false}
        aiEnabled={getFeatures().aiAssistant}
        uiLocale={uiLocale as Locale}
        messages={messages}
        brandName={getBrand().name}
      />
    </UntilReady>
  );
}
