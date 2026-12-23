'use client';

import type { GuestDto, HouseholdDto } from '@wp/core/contracts/guests';
import { useTranslations } from 'next-intl';
import { Badge, ResponseStatus, type ResponseState } from '@/components/ui/badge';
import { overallState, stageOf, STAGE_TONE } from './model';

export function State({ state }: { state: ResponseState }) {
  const t = useTranslations('common.response');
  return <ResponseStatus state={state} label={t(state)} />;
}

export function OverallState({ household, guest }: { household: HouseholdDto; guest: GuestDto }) {
  const t = useTranslations('guests');
  const state = overallState(household, guest);
  if (typeof state === 'string') return <State state={state} />;
  return (
    <span className="text-small whitespace-nowrap text-accent tabular-nums">
      {t('partly', state)}
    </span>
  );
}

export function StageBadge({ household }: { household: HouseholdDto }) {
  const t = useTranslations('guests.stage');
  const stage = stageOf(household);
  return <Badge tone={STAGE_TONE[stage]}>{t(stage)}</Badge>;
}
