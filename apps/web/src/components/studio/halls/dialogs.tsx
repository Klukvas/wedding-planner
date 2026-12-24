'use client';

import type { ApplyHallDto, HallDto } from '@wp/core/contracts/halls';
import { useTranslations } from 'next-intl';
import { useCallback, useState, type FormEvent, type ReactNode } from 'react';
import { useProblemText } from '@/components/access/problem-text';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field } from '@/components/ui/field';
import { InlineError, Notice } from '@/components/ui/inline-error';
import { Input } from '@/components/ui/input';
import { useToast } from '@/components/ui/toast';
import { api } from '@/lib/api/client';
import { ApiError } from '@/lib/api/error';
import { MAX_TABLE_SEATS, MIN_TABLE_SEATS, roundTableGrid } from './grid';
import { WeddingPicker, type Target } from './wedding-picker';

/** A dialog form: one failure line, one action, focus on what still needs an answer. */
function DialogForm({
  submitLabel,
  onSubmit,
  children,
}: {
  submitLabel: string;
  /** False: something in the form needs attention. */
  onSubmit: () => Promise<boolean | void>;
  children: ReactNode;
}) {
  const problem = useProblemText();
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    const form = event.currentTarget;
    setBusy(true);
    setFailure(null);
    try {
      if ((await onSubmit()) === false) {
        requestAnimationFrame(() => form.querySelector<HTMLElement>('[aria-invalid]')?.focus());
      }
    } catch (error) {
      setFailure(problem(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form onSubmit={(event) => void submit(event)} method="post" noValidate className="grid gap-3">
      {failure ? <InlineError>{failure}</InlineError> : null}
      {children}
      <div className="flex justify-end">
        <Button type="submit" variant="primary" loading={busy}>
          {submitLabel}
        </Button>
      </div>
    </form>
  );
}

const number = (value: string) => Number(value.replace(',', '.'));

export function CreateHallForm({ studioId, onDone }: { studioId: string; onDone: () => void }) {
  const t = useTranslations('studio.halls');
  const [name, setName] = useState('');
  const [width, setWidth] = useState('20');
  const [length, setLength] = useState('15');
  const [tables, setTables] = useState('10');
  const [seats, setSeats] = useState('10');
  const [errors, setErrors] = useState<Record<string, string>>({});

  const submit = async () => {
    const [w, h, count, perTable] = [width, length, tables, seats].map(number) as number[] & {
      length: 4;
    };
    const found: Record<string, string> = {};
    const side = (value: number) => value >= 3 && value <= 200;
    if (!name.trim()) found.name = t('nameMissing');
    if (!side(w!)) found.width = t('sideInvalid');
    if (!side(h!)) found.length = t('sideInvalid');
    if (!Number.isInteger(count) || count! < 0 || count! > 100) found.tables = t('tablesInvalid');
    if (!Number.isInteger(perTable) || perTable! < MIN_TABLE_SEATS || perTable! > MAX_TABLE_SEATS) {
      found.seats = t('seatsInvalid', { min: MIN_TABLE_SEATS, max: MAX_TABLE_SEATS });
    }
    const widthCm = Math.round(w! * 100);
    const heightCm = Math.round(h! * 100);
    const elements =
      Object.keys(found).length === 0 ? roundTableGrid(widthCm, heightCm, count!, perTable!) : [];
    if (!elements) found.tables = t('tablesDoNotFit');
    setErrors(found);
    if (Object.keys(found).length > 0) return false;
    await api(`/studios/${studioId}/halls`, {
      method: 'POST',
      body: { name: name.trim(), widthCm, heightCm, elements },
    });
    onDone();
  };
  const numeric = (value: string, set: (value: string) => void, mode: 'decimal' | 'numeric') => (
    <Input value={value} inputMode={mode} onChange={(e) => set(e.target.value)} />
  );

  return (
    <DialogForm submitLabel={t('create')} onSubmit={submit}>
      <Field label={t('name')} error={errors.name}>
        <Input autoFocus value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
      </Field>
      <div className="grid grid-cols-2 items-start gap-3">
        <Field label={t('width')} error={errors.width}>
          {numeric(width, setWidth, 'decimal')}
        </Field>
        <Field label={t('length')} error={errors.length}>
          {numeric(length, setLength, 'decimal')}
        </Field>
        <Field label={t('tables')} error={errors.tables}>
          {numeric(tables, setTables, 'numeric')}
        </Field>
        <Field label={t('seatsPerTable')} error={errors.seats}>
          {numeric(seats, setSeats, 'numeric')}
        </Field>
      </div>
    </DialogForm>
  );
}

export function RenameHallForm({
  studioId,
  hall,
  onDone,
  onStale,
}: {
  studioId: string;
  hall: HallDto;
  onDone: () => void;
  onStale: () => void;
}) {
  const t = useTranslations('studio.halls');
  const common = useTranslations('common');
  const [name, setName] = useState(hall.name);
  const [missing, setMissing] = useState(false);
  const [stale, setStale] = useState(false);
  return (
    <DialogForm
      submitLabel={common('save')}
      onSubmit={async () => {
        if (!name.trim()) {
          setMissing(true);
          return false;
        }
        setStale(false);
        try {
          await api(`/studios/${studioId}/halls/${hall.id}`, {
            method: 'PATCH',
            body: { name: name.trim() },
            headers: { 'if-match': `${hall.revision}` },
          });
        } catch (error) {
          if (!(error instanceof ApiError && error.code === 'stale_version')) throw error;
          setStale(true);
          onStale();
          return;
        }
        onDone();
      }}
    >
      {stale ? <InlineError>{t('stale')}</InlineError> : null}
      <Field label={t('name')} error={missing ? t('nameMissing') : null}>
        <Input autoFocus value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
      </Field>
    </DialogForm>
  );
}

function FromWeddingForm({ studioId, onDone }: { studioId: string; onDone: () => void }) {
  const t = useTranslations('studio.halls');
  const [target, setTarget] = useState<Target>({ weddingId: '', eventId: '' });
  const [name, setName] = useState('');
  const [tried, setTried] = useState(false);
  const [noHall, setNoHall] = useState(false);
  return (
    <DialogForm
      submitLabel={t('saveTemplate')}
      onSubmit={async () => {
        setTried(true);
        setNoHall(false);
        if (!target.weddingId || !target.eventId || !name.trim()) return false;
        try {
          await api(`/studios/${studioId}/halls/from-plan`, {
            method: 'POST',
            body: { name: name.trim(), ...target },
          });
        } catch (error) {
          if (!(error instanceof ApiError && error.code === 'not_found')) throw error;
          setNoHall(true);
          return false;
        }
        onDone();
      }}
    >
      <WeddingPicker studioId={studioId} value={target} onChange={setTarget} missing={tried} />
      {noHall ? <Notice tone="warn">{t('noHallYet')}</Notice> : null}
      <Field label={t('name')} error={tried && !name.trim() ? t('nameMissing') : null}>
        <Input value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
      </Field>
    </DialogForm>
  );
}

interface Loss {
  elements: number;
  seats: number;
}

function ApplyForm({
  studioId,
  hall,
  onDone,
}: {
  studioId: string;
  hall: HallDto;
  onDone: () => void;
}) {
  const t = useTranslations('studio.halls');
  const toast = useToast();
  const [target, setTarget] = useState<Target>({ weddingId: '', eventId: '' });
  const [tried, setTried] = useState(false);
  const [loss, setLoss] = useState<Loss | null>(null);
  const choose = useCallback((next: Target) => {
    setTarget(next);
    // A confirmation belongs to the hall it described.
    setLoss(null);
  }, []);

  return (
    <DialogForm
      submitLabel={t(loss ? 'replaceConfirm' : 'apply')}
      onSubmit={async () => {
        setTried(true);
        if (!target.weddingId || !target.eventId) return false;
        try {
          const result = await api<ApplyHallDto>(
            `/studios/${studioId}/halls/${hall.id}/apply${loss ? '?confirm=true' : ''}`,
            { method: 'POST', body: target },
          );
          toast({
            message: result.displaced
              ? t('appliedDisplaced', { count: result.displaced })
              : t('applied'),
          });
        } catch (error) {
          if (!(error instanceof ApiError && error.code === 'confirmation_required')) throw error;
          setLoss(error.details as Loss);
          return;
        }
        onDone();
      }}
    >
      <WeddingPicker studioId={studioId} value={target} missing={tried} onChange={choose} />
      {loss ? (
        <Notice tone="warn" role="alert">
          <p className="font-medium">{t('replaceTitle')}</p>
          <p>{t('replaceBody', { elements: loss.elements })}</p>
          {loss.seats > 0 ? <p>{t('replaceSeats', { seats: loss.seats })}</p> : null}
        </Notice>
      ) : null}
    </DialogForm>
  );
}

export type HallDialog =
  { kind: 'create' } | { kind: 'fromWedding' } | { kind: 'rename' | 'apply'; hall: HallDto };

export function HallDialogs({
  studioId,
  dialog,
  onClose,
  onDone,
}: {
  studioId: string;
  dialog: HallDialog | null;
  onClose: () => void;
  onDone: () => void;
}) {
  const t = useTranslations('studio.halls');
  const done = () => {
    onDone();
    onClose();
  };
  const titles = {
    create: t('newTitle'),
    fromWedding: t('fromWeddingTitle'),
    rename: t('renameTitle'),
    apply: dialog?.kind === 'apply' ? t('applyTitle', { name: dialog.hall.name }) : '',
  };
  const descriptions = {
    create: t('newBody'),
    fromWedding: t('fromWeddingBody'),
    rename: undefined,
    apply: t('applyBody'),
  };
  return (
    <Dialog
      open={dialog !== null}
      onOpenChange={(open) => !open && onClose()}
      title={dialog ? titles[dialog.kind] : ''}
      description={dialog ? descriptions[dialog.kind] : undefined}
    >
      {dialog?.kind === 'create' ? <CreateHallForm studioId={studioId} onDone={done} /> : null}
      {dialog?.kind === 'fromWedding' ? (
        <FromWeddingForm studioId={studioId} onDone={done} />
      ) : null}
      {dialog?.kind === 'rename' ? (
        <RenameHallForm studioId={studioId} hall={dialog.hall} onDone={done} onStale={onDone} />
      ) : null}
      {dialog?.kind === 'apply' ? (
        <ApplyForm studioId={studioId} hall={dialog.hall} onDone={done} />
      ) : null}
    </Dialog>
  );
}
