'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Eye, Trash2 } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { useSalesNotice } from '@/components/billing/sales-notice';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { IconButton } from '@/components/ui/icon-button';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import { useToast } from '@/components/ui/toast';
import { ApiError } from '@/lib/api/error';
import { useErrorText } from '@/lib/query/use-error-text';
import { useEditor, useEngine } from './context';

export function VersionsDialog({
  open,
  onOpenChange,
  queryKey,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  queryKey: readonly string[];
}) {
  const t = useTranslations('seating.versions');
  const errors = useTranslations('errors');
  const salesNotice = useSalesNotice();
  const locale = useLocale();
  const { engine, ui } = useEditor();
  const canWrite = useEngine((s) => s.canWrite);
  const versions = engine.adapter.versions!;
  const toast = useToast();
  const errorText = useErrorText();
  const client = useQueryClient();
  const [name, setName] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  // Restores and a partner's saves add versions while the dialog is closed.
  const list = useQuery({
    queryKey,
    queryFn: () => versions.list(),
    enabled: open,
    refetchOnMount: 'always',
  });
  const when = new Intl.DateTimeFormat(locale, {
    day: 'numeric',
    month: 'long',
    hour: '2-digit',
    minute: '2-digit',
  });

  const run = async (key: string, action: () => Promise<void>) => {
    setBusy(key);
    try {
      // What is still on its way belongs to the version too.
      await engine.settled();
      await action();
    } catch (error) {
      const message =
        salesNotice && error instanceof ApiError && error.code === 'plan_limit_reached'
          ? errors('version_limit')
          : errorText(error);
      toast({ tone: 'error', message });
    } finally {
      setBusy(null);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={t('title')} description={t('hint')}>
      {canWrite ? (
        <form
          className="flex gap-2"
          method="post"
          onSubmit={(event) => {
            event.preventDefault();
            void run('save', async () => {
              await versions.save(name.trim() || undefined);
              setName('');
              await client.invalidateQueries({ queryKey });
            });
          }}
        >
          <Input
            aria-label={t('name')}
            placeholder={t('name')}
            maxLength={80}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
          <Button type="submit" variant="primary" loading={busy === 'save'}>
            {t('save')}
          </Button>
        </form>
      ) : null}
      {list.isPending ? (
        <p className="mt-4 flex justify-center">
          <Spinner />
        </p>
      ) : list.isError ? (
        <p className="mt-4 text-small text-danger">{errorText(list.error)}</p>
      ) : list.data.length === 0 ? (
        <p className="mt-4 text-small text-text-muted">{t('empty')}</p>
      ) : (
        <ul className="mt-4 max-h-[46dvh] overflow-y-auto">
          {list.data.map((version) => {
            const title = version.name ?? t(`reasons.${version.reason}`);
            return (
              <li key={version.id} className="flex items-center gap-2 border-t border-line py-2">
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">{title}</span>
                  <span className="block text-caption text-text-muted tabular-nums">
                    {when.format(new Date(version.createdAt))}
                  </span>
                </span>
                <Button
                  size="sm"
                  icon={Eye}
                  loading={busy === version.id}
                  onClick={() =>
                    void run(version.id, async () => {
                      const preview = await versions.preview(version.id);
                      ui.setState({ preview, selection: [], seat: null, carry: null });
                      onOpenChange(false);
                    })
                  }
                >
                  {t('look')}
                </Button>
                {canWrite ? (
                  <IconButton
                    size="sm"
                    icon={Trash2}
                    label={t('delete', { name: title })}
                    loading={busy === `delete:${version.id}`}
                    onClick={() =>
                      void run(`delete:${version.id}`, async () => {
                        await versions.remove(version.id);
                        await client.invalidateQueries({ queryKey });
                      })
                    }
                  />
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </Dialog>
  );
}
