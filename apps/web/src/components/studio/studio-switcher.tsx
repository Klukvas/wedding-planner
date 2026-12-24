'use client';

import { useTranslations } from 'next-intl';
import { Select } from '@/components/ui/select';
import { UntilReady } from '@/components/ui/until-ready';
import { STUDIO_COOKIE } from './studio-cookie';

export function StudioSwitcher({
  current,
  studios,
}: {
  current: string;
  studios: readonly { id: string; name: string }[];
}) {
  const t = useTranslations('studio');
  return (
    <div className="mb-4 flex justify-end">
      <UntilReady>
        <Select
          aria-label={t('switcher')}
          className="w-full md:w-72"
          value={current}
          options={studios.map((studio) => ({ value: studio.id, label: studio.name }))}
          onValueChange={(id) => {
            document.cookie = `${STUDIO_COOKIE}=${encodeURIComponent(id)}; path=/; max-age=31536000; samesite=lax`;
            // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- every cached list belongs to the other studio
            window.location.assign('/studio/weddings');
          }}
        />
      </UntilReady>
    </div>
  );
}
