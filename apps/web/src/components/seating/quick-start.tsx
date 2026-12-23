'use client';

import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { UpgradeLink } from '@/components/billing/plan-link';
import { Button } from '@/components/ui/button';
import { Segmented } from '@/components/ui/segmented';
import { Stepper } from '@/components/ui/stepper';
import { quickStart, seatsPerBanquet, tablesFor, type QuickStart } from '@/lib/floor/quick-start';
import { NumberField } from './number-field';

/** An empty hall and two ways to begin: a ready arrangement or a blank sheet. */
export function QuickStartCard({
  guests,
  maxTables,
  hall,
  busy,
  onCreate,
  onEmpty,
}: {
  guests: number;
  /** Tables the plan still takes; null is unlimited. */
  maxTables: number | null;
  hall: { widthCm: number; heightCm: number };
  busy: boolean;
  onCreate: (result: QuickStart) => void;
  onEmpty: () => void;
}) {
  const t = useTranslations('seating.empty');
  const [kind, setKind] = useState<'round' | 'banquet'>('round');
  const [perTable, setPerTable] = useState(10);
  const [tables, setTables] = useState<number | null>(null);
  const [width, setWidth] = useState(hall.widthCm / 100);
  const [length, setLength] = useState(hall.heightCm / 100);
  const each = kind === 'round' ? perTable : seatsPerBanquet();
  const limit = maxTables ?? 60;
  const count = Math.min(limit, tables ?? Math.max(1, tablesFor(guests || 100, each)));
  const result = quickStart({
    kind,
    tables: count,
    perTable: each,
    hall: { widthCm: Math.round(width * 100), heightCm: Math.round(length * 100) },
    stageText: t('stage'),
  });
  return (
    <div className="w-full max-w-md rounded-xl border border-line-strong bg-surface p-5 shadow-lift md:p-6">
      <h2 className="font-display text-display-s">{t('title')}</h2>
      <p className="mt-1 text-small text-text-muted">
        {guests > 0 ? t('forGuests', { count: guests }) : t('noGuests')}
      </p>
      <div className="mt-4 grid gap-3">
        <Segmented
          block
          label={t('kind')}
          value={kind}
          onValueChange={(next) => {
            setKind(next);
            setTables(null);
          }}
          options={[
            { value: 'round', label: t('round') },
            { value: 'banquet', label: t('banquet') },
          ]}
        />
        {kind === 'round' ? (
          <div className="flex items-center justify-between gap-3">
            <span aria-hidden="true">{t('perTable')}</span>
            <Stepper
              label={t('perTable')}
              value={perTable}
              min={4}
              max={12}
              onValueChange={(next) => {
                setPerTable(next);
                setTables(null);
              }}
            />
          </div>
        ) : null}
        <div className="flex items-center justify-between gap-3">
          <span aria-hidden="true">{t('tables')}</span>
          <Stepper
            label={t('tables')}
            value={count}
            min={1}
            max={limit}
            onValueChange={setTables}
          />
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3 text-small">
          <NumberField
            label={t('width')}
            unit={t('m')}
            step={1}
            min={3}
            max={200}
            value={width}
            onCommit={setWidth}
          />
          <NumberField
            label={t('length')}
            unit={t('m')}
            step={1}
            min={3}
            max={200}
            value={length}
            onCommit={setLength}
          />
        </div>
      </div>
      {maxTables !== null ? (
        <p className="mt-3 flex flex-wrap items-center gap-x-3 text-caption text-text-muted">
          {t('freeLimit', { count: maxTables })}
          <UpgradeLink from="seating" />
        </p>
      ) : null}
      <p className="mt-3 text-small tabular-nums">
        {t('result', { tables: result.tables, seats: result.seats })}
      </p>
      <div className="mt-4 flex flex-wrap gap-2">
        <Button
          variant="primary"
          loading={busy}
          disabled={count < 1}
          onClick={() => onCreate(result)}
        >
          {t('create')}
        </Button>
        <Button variant="quiet" onClick={onEmpty}>
          {t('blank')}
        </Button>
      </div>
    </div>
  );
}
