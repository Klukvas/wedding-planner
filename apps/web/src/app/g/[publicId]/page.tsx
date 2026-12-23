import { cookies } from 'next/headers';
import { buildCardData } from '@/components/invitation/card-data';
import { GuestCredit } from '@/components/invitation/guest-credit';
import {
  guestLocale,
  loadGuest,
  loadPublicWedding,
  siteOf,
} from '@/components/invitation/guest-data';
import { InvitationPage } from '@/components/invitation/invitation-page';
import { NeutralPage } from '@/components/invitation/neutral-page';
import { StatusView } from '@/components/invitation/status-view';
import { shortNames } from '@/components/invitation/text';
import { getTemplate } from '@/templates/registry';
import { TEMPLATE_KEYS, type TemplateKey } from '@wp/core/contracts/site';

type Props = {
  params: Promise<{ publicId: string }>;
  searchParams: Promise<{ template?: string | string[] }>;
};

/** The design gallery switch also lets a developer look at any template with real data. */
async function previewTemplate(searchParams: Props['searchParams']) {
  if (process.env.UI_GALLERY !== 'on') return undefined;
  const { template } = await searchParams;
  return typeof template === 'string' && (TEMPLATE_KEYS as readonly string[]).includes(template)
    ? (template as TemplateKey)
    : undefined;
}

export default async function GuestPage({ params, searchParams }: Props) {
  const { publicId } = await params;
  const load = await loadGuest(publicId);
  const preview = await previewTemplate(searchParams);

  if (load.state === 'revoked') return <StatusView reason="revoked" />;
  if (load.state === 'anonymous') {
    const wedding = await loadPublicWedding(publicId);
    const locale = await guestLocale(wedding);
    const site = siteOf(wedding);
    return (
      <NeutralPage
        publicId={publicId}
        locale={locale}
        wedding={wedding}
        site={site}
        template={getTemplate(preview ?? site?.templateKey)}
      />
    );
  }

  const { view } = load;
  const locale = await guestLocale({ ...view.wedding, preferred: view.locale });
  if (load.state === 'closed') {
    return (
      <StatusView reason="closed" locale={locale}>
        <GuestCredit view={view} locale={locale} />
      </StatusView>
    );
  }

  const site = siteOf(view);
  const card = await buildCardData({
    locale,
    fallback: view.wedding.defaultLocale,
    wedding: view.wedding,
    events: view.events,
    content: site?.content,
    addressees: [...shortNames(view.guests).values()],
    media: site?.media,
  });
  const opened = (await cookies()).has(`wp_env_${view.householdPublicId}`);
  return (
    <InvitationPage
      view={view}
      locale={locale}
      template={getTemplate(preview ?? site?.templateKey)}
      site={site}
      card={card}
      envelope={!opened}
    />
  );
}
