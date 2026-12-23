import { getTranslations } from 'next-intl/server';

export default async function NotFound() {
  const t = await getTranslations('errors');
  return (
    <main className="mx-auto flex min-h-dvh max-w-md items-center px-6">
      <p>{t('not_found')}</p>
    </main>
  );
}
