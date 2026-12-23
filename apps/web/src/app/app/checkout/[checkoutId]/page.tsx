import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { TestCheckout, type FakeCheckout } from '@/components/billing/test-checkout';
import { ClientMessages } from '@/i18n/client-messages';
import { ApiError, apiGet } from '@/lib/server/api';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('billing'))('test.pageTitle') };
}

/**
 * The API answers only while the fake payment driver is on and only to the buyer; in every
 * other case there is no such page.
 */
export default async function TestCheckoutPage({
  params,
}: {
  params: Promise<{ checkoutId: string }>;
}) {
  const { checkoutId } = await params;
  let checkout: FakeCheckout;
  try {
    checkout = await apiGet<FakeCheckout>(
      `/billing/fake/checkouts/${encodeURIComponent(checkoutId)}`,
    );
  } catch (error) {
    if (error instanceof ApiError && (error.status === 404 || error.status === 400)) notFound();
    throw error;
  }
  return (
    <ClientMessages namespaces={['billing', 'access']}>
      <TestCheckout checkoutId={checkoutId} checkout={checkout} />
    </ClientMessages>
  );
}
