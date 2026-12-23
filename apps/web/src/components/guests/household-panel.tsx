'use client';

import type { Locale } from '@wp/config/locales';
import type { EventDto } from '@wp/core/contracts/events';
import type { HouseholdDto } from '@wp/core/contracts/guests';
import { Pencil, Trash2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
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
  initialMode,
  events,
  timezone,
  defaultLocale,
  partners,
  groups,
  access,
  onClose,
  onCreated,
  onDelete,
}: {
  weddingId: string;
  /** Absent: the form of a new household. */
  household?: HouseholdDto;
  initialMode: PanelMode;
  events: readonly EventDto[];
  timezone: string;
  defaultLocale: Locale;
  partners: readonly [string, string];
  groups: readonly string[];
  access: PanelAccess;
  onClose: () => void;
  onCreated: (household: HouseholdDto) => void;
  onDelete: (household: HouseholdDto) => void;
}) {
  const t = useTranslations('guests');
  const common = useTranslations('common');
  const [mode, setMode] = useState<PanelMode>(household ? initialMode : 'edit');
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const notes = useDietary(weddingId, access.dietary !== null);
  const dietary =
    access.dietary && notes.data ? new Map(notes.data.notes.map((n) => [n.guestId, n.text])) : null;
  // The form reads the stored notes once, so it waits for them.
  const waiting = mode === 'edit' && access.dietary !== null && notes.isPending && household;

  const leaveMode = () => {
    setDirty(false);
    if (household) setMode('view');
    else onClose();
  };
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
              onClick={() => onDelete(household!)}
            >
              {t('actions.delete')}
            </Button>
          ) : null}
          {/* Keys stop React reusing this button as the submit button in the middle of a click. */}
          <Button key="edit" icon={Pencil} onClick={() => setMode('edit')}>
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
      onClose={onClose}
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
          dietary={dietary}
          canWrite={access.write}
          linkAccess={access.invitation}
          onAnswers={() => setMode('answers')}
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
