import { getTranslations } from 'next-intl/server';

export default async function FinderNotFound() {
  const t = await getTranslations('finder');
  return (
    <main
      data-guest
      className="mx-auto flex min-h-dvh max-w-md flex-col justify-center px-4 py-12 text-center"
    >
      <h1 className="font-display text-display-l">{t('notFoundTitle')}</h1>
      <p className="mt-3 text-body-touch text-text-secondary">{t('notFoundBody')}</p>
    </main>
  );
}
