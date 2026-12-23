'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  NotificationPreferencesDto,
  UpdatePreferencesInput,
} from '@wp/core/contracts/notifications';
import { useTranslations } from 'next-intl';
import { InlineError } from '@/components/ui/inline-error';
import { Segmented } from '@/components/ui/segmented';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import { api } from '@/lib/api/client';
import { useErrorText } from '@/lib/query/use-error-text';
import { Block } from './block';

const KEY = ['notifications', 'preferences'] as const;
const PATH = '/notifications/preferences';

/** Optional e-mail only; letters about signing in always arrive. Each switch applies at once. */
export function NotificationsBlock() {
  const t = useTranslations('settings.account.mail');
  const errorText = useErrorText();
  const client = useQueryClient();
  const query = useQuery({
    queryKey: KEY,
    queryFn: ({ signal }) => api<NotificationPreferencesDto>(PATH, { signal }),
  });
  const save = useMutation({
    mutationFn: (patch: UpdatePreferencesInput) =>
      api<NotificationPreferencesDto>(PATH, { method: 'PUT', body: patch }),
    onMutate: async (patch) => {
      await client.cancelQueries({ queryKey: KEY });
      const before = client.getQueryData<NotificationPreferencesDto>(KEY);
      client.setQueryData<NotificationPreferencesDto>(
        KEY,
        (data) => data && ({ ...data, ...patch } as NotificationPreferencesDto),
      );
      return { before };
    },
    onError: (_error, _patch, context) => client.setQueryData(KEY, context?.before),
    onSettled: () => client.invalidateQueries({ queryKey: KEY }),
  });
  const prefs = query.data;

  return (
    <Block title={t('title')}>
      {query.isPending ? <Skeleton className="h-40 w-full" /> : null}
      {query.error && !prefs ? <InlineError>{errorText(query.error)}</InlineError> : null}
      {prefs ? (
        <div className="grid w-full gap-2">
          <Switch
            label={t('all')}
            hint={t('allHint')}
            checked={prefs.all}
            onChange={(event) => save.mutate({ all: event.target.checked })}
          />
          <div className="grid gap-2 border-t border-line pt-2">
            <Switch
              label={t('digest')}
              hint={t('digestHint')}
              disabled={!prefs.all}
              checked={prefs.all && prefs.digest}
              onChange={(event) => save.mutate({ digest: event.target.checked })}
            />
            {prefs.all && prefs.digest ? (
              <Segmented
                label={t('frequency')}
                value={prefs.digestFrequency}
                onValueChange={(digestFrequency) => save.mutate({ digestFrequency })}
                className="justify-self-start"
                options={[
                  { value: 'daily', label: t('daily') },
                  { value: 'few_hours', label: t('fewHours') },
                ]}
              />
            ) : null}
            <Switch
              label={t('deadline')}
              hint={t('deadlineHint')}
              disabled={!prefs.all}
              checked={prefs.all && prefs.deadline}
              onChange={(event) => save.mutate({ deadline: event.target.checked })}
            />
            <Switch
              label={t('payments')}
              disabled={!prefs.all}
              checked={prefs.all && prefs.payments}
              onChange={(event) => save.mutate({ payments: event.target.checked })}
            />
          </div>
        </div>
      ) : null}
    </Block>
  );
}
