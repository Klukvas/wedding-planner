'use client';

import { useMutation } from '@tanstack/react-query';
import type { Locale } from '@wp/config/locales';
import type { EventDto, MenuOptionDto, MenuOptionInput } from '@wp/core/contracts/events';
import { DISH_KINDS } from '@wp/core/contracts/events';
import { Pencil, Plus, Trash2 } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { ConfirmDialog, Dialog } from '@/components/ui/dialog';
import { Field } from '@/components/ui/field';
import { IconButton } from '@/components/ui/icon-button';
import { InlineError } from '@/components/ui/inline-error';
import { Select } from '@/components/ui/select';
import { api } from '@/lib/api/client';
import { ApiError } from '@/lib/api/error';
import { useErrorText } from '@/lib/query/use-error-text';
import { localized } from './event-text';
import { LocalizedFields, texts, textValue } from './localized-fields';

type Kind = MenuOptionDto['kind'];

function DishForm({
  base,
  option,
  locales,
  onDone,
}: {
  base: string;
  option: MenuOptionDto | null;
  locales: readonly Locale[];
  onDone: () => void;
}) {
  const t = useTranslations('events.menu');
  const common = useTranslations('common');
  const errorText = useErrorText();
  const [label, setLabel] = useState(() => texts(option?.label));
  const [description, setDescription] = useState(() => texts(option?.description));
  const [kind, setKind] = useState<Kind>(option?.kind ?? 'other');
  const [child, setChild] = useState(option?.isChildMenu ?? false);
  const [tried, setTried] = useState(false);
  const missing = textValue(label) === null;

  const save = useMutation({
    meta: { silent: true },
    mutationFn: () => {
      const body: MenuOptionInput = {
        label: textValue(label)!,
        description: textValue(description),
        kind,
        isChildMenu: child,
      };
      return api(option ? `${base}/${option.id}` : base, {
        method: option ? 'PATCH' : 'POST',
        body,
      });
    },
    onSuccess: onDone,
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    setTried(true);
    if (!missing) save.mutate();
  };

  return (
    <form onSubmit={submit} method="post" noValidate className="grid gap-3">
      {save.error ? <InlineError>{errorText(save.error)}</InlineError> : null}
      <LocalizedFields
        label={t('name')}
        locales={locales}
        value={label}
        onChange={setLabel}
        maxLength={120}
        error={tried && missing ? t('nameMissing') : null}
      />
      <LocalizedFields
        label={t('description')}
        locales={locales}
        value={description}
        onChange={setDescription}
        maxLength={500}
      />
      <Field label={t('kind')}>
        <Select
          value={kind}
          onValueChange={(value) => setKind(value as Kind)}
          options={DISH_KINDS.map((value) => ({ value, label: t(`kinds.${value}`) }))}
        />
      </Field>
      <Checkbox
        label={t('childDish')}
        hint={t('childHint')}
        checked={child}
        onChange={(event) => setChild(event.target.checked)}
      />
      <div className="flex justify-end gap-2">
        <Button onClick={onDone}>{common('cancel')}</Button>
        <Button type="submit" variant="primary" loading={save.isPending}>
          {common('save')}
        </Button>
      </div>
    </form>
  );
}

/** Dishes save one by one, apart from the rest of the event. */
export function MenuEditor({
  weddingId,
  event,
  locales,
  onChanged,
}: {
  weddingId: string;
  event: EventDto;
  locales: readonly Locale[];
  onChanged: () => Promise<unknown>;
}) {
  const t = useTranslations('events.menu');
  const locale = useLocale() as Locale;
  const errorText = useErrorText();
  const base = `/weddings/${weddingId}/events/${event.id}/menu`;
  const [editing, setEditing] = useState<MenuOptionDto | 'new' | null>(null);
  const [asking, setAsking] = useState<{ option: MenuOptionDto; answers: number } | null>(null);

  const remove = useMutation({
    meta: { silent: true },
    mutationFn: ({ option, confirm }: { option: MenuOptionDto; confirm: boolean }) =>
      api(`${base}/${option.id}?confirm=${String(confirm)}`, { method: 'DELETE' }),
    onSuccess: () => onChanged(),
    onError: (error, { option }) => {
      if (error instanceof ApiError && error.code === 'confirmation_required') {
        const answers = (error.details as { answers?: number } | undefined)?.answers ?? 0;
        setAsking({ option, answers });
      }
    },
  });
  const failed =
    remove.error &&
    !(remove.error instanceof ApiError && remove.error.code === 'confirmation_required');

  return (
    <section className="border-t border-line pt-4">
      <h3 className="font-medium">{t('title')}</h3>
      <p className="text-small text-text-muted">{t('hint')}</p>
      {failed ? <InlineError className="mt-2">{errorText(remove.error)}</InlineError> : null}
      {event.menu.length > 0 ? (
        <ul className="mt-2 border-t border-line">
          {event.menu.map((option) => (
            <li key={option.id} className="flex items-center gap-2 border-b border-line py-1.5">
              <span className="min-w-0 flex-1 wrap-anywhere">
                {localized(option.label, locale)}
                <span className="ml-2 text-caption text-text-muted">
                  {t(`kinds.${option.kind}`)}
                </span>
                {option.isChildMenu ? <Badge className="ml-2">{t('childBadge')}</Badge> : null}
              </span>
              <IconButton
                icon={Pencil}
                size="sm"
                label={t('edit', { name: localized(option.label, locale) })}
                onClick={() => setEditing(option)}
              />
              <IconButton
                icon={Trash2}
                size="sm"
                label={t('remove', { name: localized(option.label, locale) })}
                loading={remove.isPending && remove.variables?.option.id === option.id}
                onClick={() => remove.mutate({ option, confirm: false })}
              />
            </li>
          ))}
        </ul>
      ) : null}
      <Button size="sm" icon={Plus} className="mt-3" onClick={() => setEditing('new')}>
        {t('add')}
      </Button>

      <Dialog
        open={editing !== null}
        onOpenChange={(open) => !open && setEditing(null)}
        title={t(editing === 'new' ? 'newTitle' : 'editTitle')}
      >
        {editing !== null ? (
          <DishForm
            base={base}
            option={editing === 'new' ? null : editing}
            locales={locales}
            onDone={() => {
              setEditing(null);
              void onChanged();
            }}
          />
        ) : null}
      </Dialog>
      <ConfirmDialog
        open={asking !== null}
        onOpenChange={(open) => !open && setAsking(null)}
        title={t('removeTitle')}
        description={t('removeBody', { count: asking?.answers ?? 0 })}
        confirmLabel={t('removeConfirm')}
        onConfirm={() => remove.mutateAsync({ option: asking!.option, confirm: true })}
      />
    </section>
  );
}
