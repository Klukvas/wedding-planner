'use client';

import type {
  BudgetCategoryDto,
  BudgetItemDto,
  PaymentDto,
  VendorDto,
} from '@wp/core/contracts/budget';
import { LIMITS } from '@wp/config/limits';
import { readAmount } from '@wp/core/budget';
import type { Currency } from '@wp/core/money';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { DateField } from '@/components/ui/date-time';
import { Field } from '@/components/ui/field';
import { Input, PhoneInput, Textarea } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { api } from '@/lib/api/client';
import { useErrorText } from '@/lib/query/use-error-text';
import { FormDialog } from './form-dialog';
import { amountInput, useMoney } from './money';

const NONE = 'none';

interface Base {
  weddingId: string;
  currency: Currency;
  onClose: () => void;
}

/** One write to the budget: the list is read again, the dialog closes, failures stay in it. */
function useSave(weddingId: string, onClose: () => void) {
  const client = useQueryClient();
  const errorText = useErrorText();
  const mutation = useMutation({
    // Offline, fail and say so: a paused save only spins.
    networkMode: 'always',
    mutationFn: (request: { path: string; method: 'POST' | 'PATCH' | 'DELETE'; body?: unknown }) =>
      api(`/weddings/${weddingId}/budget/${request.path}`, {
        method: request.method,
        body: request.body,
      }),
    meta: { silent: true },
    onSuccess: async (_, request) => {
      if (request.path.startsWith('vendors')) {
        await client.invalidateQueries({ queryKey: ['day-contacts', weddingId] });
      }
      await client.invalidateQueries({ queryKey: ['budget', weddingId] });
      onClose();
    },
  });
  return {
    pending: mutation.isPending,
    error: mutation.error ? errorText(mutation.error) : null,
    send: mutation.mutate,
    sendAsync: mutation.mutateAsync,
  };
}

/** Values of a form, whether they differ from the start, and messages after a first try. */
function useForm<T extends Record<string, string>>(initial: T) {
  const [values, setValues] = useState(initial);
  const [tried, setTried] = useState(false);
  return {
    values,
    tried,
    setTried,
    set: (patch: Partial<T>) => setValues((old) => ({ ...old, ...patch })),
    dirty: Object.keys(initial).some((key) => values[key] !== initial[key]),
  };
}

const text = (value: string) => value.trim() || null;

/** An amount field: null when left empty, else the amount or what to say under the field. */
function useAmount(currency: Currency) {
  const t = useTranslations('budget');
  const money = useMoney(currency);
  return (input: string): { minor: number | null; problem?: string } => {
    if (!input.trim()) return { minor: null };
    const read = readAmount(input);
    if ('minor' in read) return read;
    return {
      minor: null,
      problem:
        read.error === 'too_large'
          ? t('form.tooLarge', { max: money(LIMITS.maxAmountMinor) })
          : t('form.badAmount'),
    };
  };
}

export function CategoryDialog({
  weddingId,
  onClose,
  category,
}: Base & { category: BudgetCategoryDto | null }) {
  const t = useTranslations('budget');
  const save = useSave(weddingId, onClose);
  const form = useForm({ name: category?.name ?? '' });
  const { name } = form.values;
  const missing = form.tried && !name.trim() ? t('form.required') : undefined;
  return (
    <FormDialog
      title={t(category ? 'dialog.category' : 'dialog.newCategory')}
      dirty={form.dirty}
      pending={save.pending}
      error={save.error}
      submitLabel={category ? undefined : t('form.add')}
      onClose={onClose}
      onSubmit={() => {
        form.setTried(true);
        if (!name.trim()) return;
        save.send({
          path: category ? `categories/${category.id}` : 'categories',
          method: category ? 'PATCH' : 'POST',
          body: { name: name.trim() },
        });
      }}
      remove={
        category
          ? {
              label: t('delete.categoryConfirm'),
              title: t('delete.categoryTitle'),
              description: t('delete.categoryBody', {
                name: category.name,
                count: category.items.length,
              }),
              onConfirm: () =>
                save.sendAsync({ path: `categories/${category.id}`, method: 'DELETE' }),
            }
          : null
      }
    >
      <Field label={t('form.categoryName')} error={missing} required>
        <Input value={name} maxLength={80} onChange={(e) => form.set({ name: e.target.value })} />
      </Field>
    </FormDialog>
  );
}

export function ItemDialog({
  weddingId,
  currency,
  onClose,
  item,
  categoryId,
  categories,
  vendors,
}: Base & {
  item: BudgetItemDto | null;
  categoryId: string;
  categories: BudgetCategoryDto[];
  vendors: VendorDto[];
}) {
  const t = useTranslations('budget');
  const save = useSave(weddingId, onClose);
  const form = useForm({
    title: item?.title ?? '',
    categoryId: item?.categoryId ?? categoryId,
    planned: item ? amountInput(item.plannedMinor) : '',
    actual: amountInput(item?.actualMinor ?? null),
    vendorId: item?.vendorId ?? NONE,
    note: item?.note ?? '',
  });
  const v = form.values;
  const amountOf = useAmount(currency);
  const planned = amountOf(v.planned);
  const actual = amountOf(v.actual);
  return (
    <FormDialog
      title={t(item ? 'dialog.item' : 'dialog.newItem')}
      dirty={form.dirty}
      pending={save.pending}
      error={save.error}
      submitLabel={item ? undefined : t('form.add')}
      onClose={onClose}
      onSubmit={() => {
        form.setTried(true);
        if (!v.title.trim() || planned.problem || actual.problem) return;
        save.send({
          path: item ? `items/${item.id}` : 'items',
          method: item ? 'PATCH' : 'POST',
          body: {
            categoryId: v.categoryId,
            title: v.title.trim(),
            plannedMinor: planned.minor ?? 0,
            actualMinor: actual.minor,
            vendorId: v.vendorId === NONE ? null : v.vendorId,
            note: text(v.note),
          },
        });
      }}
      remove={
        item
          ? {
              label: t('delete.itemConfirm'),
              title: t('delete.itemTitle'),
              description: t('delete.itemBody', { name: item.title }),
              onConfirm: () => save.sendAsync({ path: `items/${item.id}`, method: 'DELETE' }),
            }
          : null
      }
    >
      <Field
        label={t('form.title')}
        error={form.tried && !v.title.trim() ? t('form.required') : undefined}
        required
      >
        <Input
          value={v.title}
          maxLength={160}
          onChange={(e) => form.set({ title: e.target.value })}
        />
      </Field>
      <Field label={t('form.category')}>
        <Select
          value={v.categoryId}
          onValueChange={(value) => form.set({ categoryId: value })}
          options={categories.map((c) => ({ value: c.id, label: c.name }))}
        />
      </Field>
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <Field
          label={t('form.planned', { currency })}
          error={form.tried ? planned.problem : undefined}
        >
          <Input
            inputMode="decimal"
            value={v.planned}
            onChange={(e) => form.set({ planned: e.target.value })}
          />
        </Field>
        <Field
          label={t('form.actual', { currency })}
          hint={t('form.actualHint')}
          error={form.tried ? actual.problem : undefined}
        >
          <Input
            inputMode="decimal"
            value={v.actual}
            onChange={(e) => form.set({ actual: e.target.value })}
          />
        </Field>
      </div>
      <Field label={t('form.vendor')}>
        <Select
          value={v.vendorId}
          onValueChange={(value) => form.set({ vendorId: value })}
          options={[
            { value: NONE, label: t('form.noVendor') },
            ...vendors.map((vendor) => ({ value: vendor.id, label: vendor.name })),
          ]}
        />
      </Field>
      <Field label={t('form.note')} optional>
        <Textarea
          value={v.note}
          maxLength={2000}
          onChange={(e) => form.set({ note: e.target.value })}
        />
      </Field>
    </FormDialog>
  );
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function VendorDialog({
  weddingId,
  currency,
  onClose,
  vendor,
}: Base & { vendor: VendorDto | null }) {
  const t = useTranslations('budget');
  const save = useSave(weddingId, onClose);
  const form = useForm({
    name: vendor?.name ?? '',
    service: vendor?.service ?? '',
    contactName: vendor?.contactName ?? '',
    phone: vendor?.phone ?? '',
    email: vendor?.email ?? '',
    website: vendor?.website ?? '',
    total: amountInput(vendor?.totalMinor ?? null),
    note: vendor?.note ?? '',
  });
  const v = form.values;
  const total = useAmount(currency)(v.total);
  const badEmail = v.email.trim() !== '' && !EMAIL.test(v.email.trim());
  const badWebsite = v.website.trim() !== '' && !/^https:\/\/\S+\.\S+/.test(v.website.trim());
  const short = [
    ['service', 120],
    ['contactName', 120],
  ] as const;
  return (
    <FormDialog
      title={t(vendor ? 'dialog.vendor' : 'dialog.newVendor')}
      dirty={form.dirty}
      pending={save.pending}
      error={save.error}
      submitLabel={vendor ? undefined : t('form.add')}
      onClose={onClose}
      onSubmit={() => {
        form.setTried(true);
        if (!v.name.trim() || total.problem || badEmail || badWebsite) return;
        save.send({
          path: vendor ? `vendors/${vendor.id}` : 'vendors',
          method: vendor ? 'PATCH' : 'POST',
          body: {
            name: v.name.trim(),
            service: text(v.service),
            contactName: text(v.contactName),
            phone: text(v.phone),
            email: text(v.email),
            website: text(v.website),
            totalMinor: total.minor,
            note: text(v.note),
          },
        });
      }}
      remove={
        vendor
          ? {
              label: t('delete.vendorConfirm'),
              title: t('delete.vendorTitle'),
              description: t('delete.vendorBody', { name: vendor.name }),
              onConfirm: () => save.sendAsync({ path: `vendors/${vendor.id}`, method: 'DELETE' }),
            }
          : null
      }
    >
      <Field
        label={t('form.name')}
        error={form.tried && !v.name.trim() ? t('form.required') : undefined}
        required
      >
        <Input
          value={v.name}
          maxLength={120}
          onChange={(e) => form.set({ name: e.target.value })}
        />
      </Field>
      {short.map(([key, length]) => (
        <Field key={key} label={t(`form.${key}`)} optional>
          <Input
            value={v[key]}
            maxLength={length}
            onChange={(e) => form.set({ [key]: e.target.value })}
          />
        </Field>
      ))}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <Field label={t('form.phone')} optional>
          <PhoneInput
            value={v.phone}
            maxLength={40}
            autoComplete="off"
            onChange={(e) => form.set({ phone: e.target.value })}
          />
        </Field>
        <Field
          label={t('form.email')}
          optional
          error={form.tried && badEmail ? t('form.badEmail') : undefined}
        >
          <Input
            type="email"
            value={v.email}
            autoComplete="off"
            onChange={(e) => form.set({ email: e.target.value })}
          />
        </Field>
      </div>
      <Field
        label={t('form.website')}
        optional
        hint={t('form.websiteHint')}
        error={form.tried && badWebsite ? t('form.badWebsite') : undefined}
      >
        <Input
          type="url"
          value={v.website}
          onChange={(e) => form.set({ website: e.target.value })}
        />
      </Field>
      <Field
        label={t('form.total', { currency })}
        optional
        error={form.tried ? total.problem : undefined}
      >
        <Input
          inputMode="decimal"
          value={v.total}
          onChange={(e) => form.set({ total: e.target.value })}
        />
      </Field>
      <Field label={t('form.note')} optional>
        <Textarea
          value={v.note}
          maxLength={2000}
          onChange={(e) => form.set({ note: e.target.value })}
        />
      </Field>
    </FormDialog>
  );
}

export function PaymentDialog({
  weddingId,
  currency,
  onClose,
  payment,
  vendorId,
  vendors,
}: Base & { payment: PaymentDto | null; vendorId: string; vendors: VendorDto[] }) {
  const t = useTranslations('budget');
  const money = useMoney(currency);
  const save = useSave(weddingId, onClose);
  const form = useForm({
    vendorId: payment?.vendorId ?? vendorId,
    amount: amountInput(payment?.amountMinor ?? null),
    dueDate: payment?.dueDate ?? '',
    status: payment?.status ?? 'planned',
    paidOn: payment?.paidOn ?? '',
    note: payment?.note ?? '',
  });
  const v = form.values;
  const amount = useAmount(currency)(v.amount);
  const problem = amount.problem ?? (amount.minor ? undefined : t('form.badAmount'));
  return (
    <FormDialog
      title={t(payment ? 'dialog.payment' : 'dialog.newPayment')}
      dirty={form.dirty}
      pending={save.pending}
      error={save.error}
      submitLabel={payment ? undefined : t('form.add')}
      onClose={onClose}
      onSubmit={() => {
        form.setTried(true);
        if (problem || !v.dueDate) return;
        const body = {
          amountMinor: amount.minor,
          dueDate: v.dueDate,
          status: v.status,
          // Left empty, the server records today.
          paidOn: v.status === 'paid' && v.paidOn ? v.paidOn : null,
          note: text(v.note),
        };
        save.send({
          path: payment ? `payments/${payment.id}` : 'payments',
          method: payment ? 'PATCH' : 'POST',
          body: payment ? body : { ...body, vendorId: v.vendorId },
        });
      }}
      remove={
        payment
          ? {
              label: t('delete.paymentConfirm'),
              title: t('delete.paymentTitle'),
              description: t('delete.paymentBody', { amount: money(payment.amountMinor) }),
              onConfirm: () => save.sendAsync({ path: `payments/${payment.id}`, method: 'DELETE' }),
            }
          : null
      }
    >
      <Field label={t('form.vendor')}>
        <Select
          value={v.vendorId}
          disabled={payment !== null}
          onValueChange={(value) => form.set({ vendorId: value })}
          options={vendors.map((vendor) => ({ value: vendor.id, label: vendor.name }))}
        />
      </Field>
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <Field
          label={t('form.amount', { currency })}
          error={form.tried ? problem : undefined}
          required
        >
          <Input
            inputMode="decimal"
            value={v.amount}
            onChange={(e) => form.set({ amount: e.target.value })}
          />
        </Field>
        <Field
          label={t('form.dueDate')}
          error={form.tried && !v.dueDate ? t('form.required') : undefined}
          required
        >
          <DateField value={v.dueDate} onChange={(e) => form.set({ dueDate: e.target.value })} />
        </Field>
      </div>
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <Field label={t('form.status')}>
          <Select
            value={v.status}
            onValueChange={(value) => form.set({ status: value as PaymentDto['status'] })}
            options={(['planned', 'paid', 'cancelled'] as const).map((s) => ({
              value: s,
              label: t(`status.${s}`),
            }))}
          />
        </Field>
        {v.status === 'paid' ? (
          <Field label={t('form.paidOn')} optional>
            <DateField value={v.paidOn} onChange={(e) => form.set({ paidOn: e.target.value })} />
          </Field>
        ) : null}
      </div>
      <Field label={t('form.note')} optional>
        <Textarea
          value={v.note}
          maxLength={2000}
          onChange={(e) => form.set({ note: e.target.value })}
        />
      </Field>
    </FormDialog>
  );
}
