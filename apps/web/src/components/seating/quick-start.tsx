'use client';

import { useTranslations } from 'next-intl';
import { useState } from 'react';
import type { HallPart } from '@wp/core/floor';
import { UpgradeLink } from '@/components/billing/plan-link';
import { Button } from '@/components/ui/button';
import { Segmented } from '@/components/ui/segmented';
import { Stepper } from '@/components/ui/stepper';
import { quickStart, seatsPerBanquet, tablesFor, type QuickStart } from '@/lib/floor/quick-start';
import { NumberField } from './number-field';

/** A typed size in metres and the one it was typed over. */
interface Size {
  value: number;
  seen: number;
}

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
  /** The shape stays as it is; the layout keeps out of its cut corners. */
  hall: { widthCm: number; heightCm: number; parts: readonly HallPart[] };
  busy: boolean;
  /** `seen` is the hall size the typed one was meant to replace. */
  onCreate: (result: QuickStart, seen: { widthCm: number; heightCm: number }) => void;
  onEmpty: () => void;
}) {
  const t = useTranslations('seating.empty');
  const [kind, setKind] = useState<'round' | 'banquet'>('round');
  const [perTable, setPerTable] = useState(10);
  const [tables, setTables] = useState<number | null>(null);
  // Untouched sizes follow the hall, a co-editor's changes included.
  const [width, setWidth] = useState<Size | null>(null);
  const [length, setLength] = useState<Size | null>(null);
  const widthM = width?.value ?? hall.widthCm / 100;
  const lengthM = length?.value ?? hall.heightCm / 100;
  const cm = (meters: number) => Math.round(meters * 100);
  const each = kind === 'round' ? perTable : seatsPerBanquet();
  const limit = maxTables ?? 60;
  const count = Math.min(limit, tables ?? Math.max(1, tablesFor(guests || 100, each)));
  const result = quickStart({
    kind,
    tables: count,
    perTable: each,
    hall: { widthCm: cm(widthM), heightCm: cm(lengthM), parts: hall.parts },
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
            value={widthM}
            onCommit={(value, seen) => setWidth({ value, seen: width?.seen ?? seen })}
          />
          <NumberField
            label={t('length')}
            unit={t('m')}
            step={1}
            min={3}
            max={200}
            value={lengthM}
            onCommit={(value, seen) => setLength({ value, seen: length?.seen ?? seen })}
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
          onClick={() =>
            onCreate(result, {
              widthCm: width ? cm(width.seen) : hall.widthCm,
              heightCm: length ? cm(length.seen) : hall.heightCm,
            })
          }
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
