'use client';

import type { Locale } from '@wp/config/locales';
import type { EventDto } from '@wp/core/contracts/events';
import type { HouseholdDto } from '@wp/core/contracts/guests';
import { Combine, Pencil, Split, Trash2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';
import { readDraft, removeDraft } from '@/lib/query/draft';
import { SidePanel } from '@/components/wedding/side-panel';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { AnswersForm } from './answers-form';
import { HouseholdDetail } from './household-detail';
import { HouseholdForm } from './household-form';
import { useDietary } from './queries';
import { StageBadge } from './status';

export type PanelMode = 'view' | 'edit' | 'answers';

export interface PanelAccess {
  write: boolean;
  delete: boolean;
  dietary: { write: boolean } | null;
  invitation: { write: boolean } | null;
}

export function HouseholdPanel({
  weddingId,
  household,
  deleting,
  initialMode,
  events,
  timezone,
  defaultLocale,
  locales,
  partners,
  groups,
  access,
  onClose,
  onCreated,
  onDelete,
  onSplit,
  onMerge,
}: {
  weddingId: string;
  /** Absent: the form of a new household. */
  household?: HouseholdDto;
  /** A deletion of this household is under way. */
  deleting: boolean;
  initialMode: PanelMode;
  events: readonly EventDto[];
  timezone: string;
  defaultLocale: Locale;
  locales: readonly Locale[];
  partners: readonly [string, string];
  groups: readonly string[];
  access: PanelAccess;
  onClose: () => void;
  onCreated: (household: HouseholdDto) => void;
  onDelete: (household: HouseholdDto) => void;
  onSplit: (household: HouseholdDto) => void;
  onMerge: (household: HouseholdDto) => void;
}) {
  const t = useTranslations('guests');
  const common = useTranslations('common');
  const keys = [
    `household:${weddingId}:${household?.id ?? 'new'}`,
    `answers:${weddingId}:${household?.id ?? 'new'}`,
  ];
  // Unsaved input from before a reload opens the form it belongs to.
  const [mode, setMode] = useState<PanelMode>(() => {
    if (!household) return 'edit';
    if (access.write && readDraft(keys[0]!)) return 'edit';
    if (access.write && readDraft(keys[1]!)) return 'answers';
    return initialMode;
  });
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const notes = useDietary(weddingId, access.dietary !== null);
  const dietary =
    access.dietary && notes.data ? new Map(notes.data.notes.map((n) => [n.guestId, n.text])) : null;
  // The form reads the stored notes once, so it waits for them.
  const waiting = mode === 'edit' && access.dietary !== null && notes.isPending && household;

  const leaveMode = () => {
    keys.forEach((key) => removeDraft(key));
    setDirty(false);
    if (household) setMode('view');
    else onClose();
  };
  // Leaving a form removes the button that was pressed; focus goes back to what opened it.
  const left = useRef(mode);
  useEffect(() => {
    const from = left.current;
    left.current = mode;
    if (mode !== 'view' || from === 'view') return;
    const opener = from === 'edit' ? '[data-panel-edit]' : '[data-panel-answers]';
    document.querySelector<HTMLElement>(opener)?.focus();
  }, [mode]);
  const formId = mode === 'edit' ? 'household-form' : 'answers-form';

  const footer =
    mode === 'view' ? (
      access.write ? (
        <>
          {access.delete ? (
            <Button
              variant="destructive"
              icon={Trash2}
              className="mr-auto"
              loading={deleting}
              onClick={() => onDelete(household!)}
            >
              {t('actions.delete')}
            </Button>
          ) : null}
          {/* Keys stop React reusing this button as the submit button in the middle of a click. */}
          <Button
            key="edit"
            data-panel-edit
            icon={Pencil}
            disabled={deleting}
            onClick={() => setMode('edit')}
          >
            {t('actions.edit')}
          </Button>
        </>
      ) : null
    ) : (
      <>
        <Button key="cancel" onClick={leaveMode}>
          {common('cancel')}
        </Button>
        <Button
          key="save"
          type="submit"
          form={formId}
          variant="primary"
          loading={busy}
          disabled={Boolean(waiting)}
        >
          {household ? common('save') : t('form.create')}
        </Button>
      </>
    );

  return (
    <SidePanel
      open
      onClose={() => {
        keys.forEach((key) => removeDraft(key));
        onClose();
      }}
      dirty={dirty}
      title={
        mode === 'answers' ? t('answers.title') : household ? household.name : t('form.newTitle')
      }
      meta={
        household ? (
          mode === 'view' ? (
            <>
              <StageBadge household={household} />
              <span>{t('detail.people', { count: household.guests.length })}</span>
            </>
          ) : mode === 'answers' ? (
            household.name
          ) : null
        ) : null
      }
      footer={footer}
    >
      {mode === 'view' && household ? (
        <HouseholdDetail
          weddingId={weddingId}
          household={household}
          events={events}
          timezone={timezone}
          defaultLocale={defaultLocale}
          locales={locales}
          dietary={dietary}
          canWrite={access.write}
          linkAccess={access.invitation}
          onAnswers={() => setMode('answers')}
          actions={
            access.write && (household.guests.length > 1 || access.delete) ? (
              <>
                {household.guests.length > 1 ? (
                  <Button
                    size="sm"
                    icon={Split}
                    disabled={deleting}
                    onClick={() => onSplit(household)}
                  >
                    {t('split.open')}
                  </Button>
                ) : null}
                {access.delete ? (
                  <Button
                    size="sm"
                    icon={Combine}
                    disabled={deleting}
                    onClick={() => onMerge(household)}
                  >
                    {t('merge.open')}
                  </Button>
                ) : null}
              </>
            ) : null
          }
        />
      ) : mode === 'answers' && household ? (
        <AnswersForm
          weddingId={weddingId}
          household={household}
          events={events}
          onDirty={setDirty}
          onDone={leaveMode}
        />
      ) : waiting ? (
        <Skeleton className="h-72 w-full" />
      ) : (
        <HouseholdForm
          weddingId={weddingId}
          locales={locales}
          household={household}
          events={events}
          partners={partners}
          groups={groups}
          dietary={access.dietary ? (dietary ?? new Map()) : null}
          canWriteDietary={Boolean(access.dietary?.write)}
          canDelete={access.delete}
          formId="household-form"
          onDirty={setDirty}
          onBusy={setBusy}
          onDone={(saved) => {
            setDirty(false);
            if (household) setMode('view');
            else onCreated(saved);
          }}
        />
      )}
    </SidePanel>
  );
}
