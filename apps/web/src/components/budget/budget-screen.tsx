'use client';

import type {
  BudgetCategoryDto,
  BudgetDto,
  BudgetItemDto,
  PaymentDto,
  VendorDto,
} from '@wp/core/contracts/budget';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronRight, Pencil, Plus } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { UpgradeLink } from '@/components/billing/plan-link';
import { Sprig } from '@/components/botanical/olive-branch';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { cx } from '@/components/ui/cx';
import { EmptyState } from '@/components/ui/empty-state';
import { IconButton } from '@/components/ui/icon-button';
import { Notice } from '@/components/ui/inline-error';
import { Meter } from '@/components/ui/meter';
import { PageHeader } from '@/components/ui/page-header';
import { Tab, TabList, TabPanel, Tabs } from '@/components/ui/tabs';
import { api } from '@/lib/api/client';
import { CategoryDialog, ItemDialog, PaymentDialog, VendorDialog } from './dialogs';
import { useMoney } from './money';
import { PaymentList, sortPayments } from './payments';
import { VendorCard } from './vendor-card';

type Editing =
  | { kind: 'category'; category: BudgetCategoryDto | null }
  | { kind: 'item'; item: BudgetItemDto | null; categoryId: string }
  | { kind: 'vendor'; vendor: VendorDto | null }
  | { kind: 'payment'; payment: PaymentDto | null; vendorId: string };

const todayIn = (timeZone: string) =>
  new Intl.DateTimeFormat('en-CA', { timeZone }).format(new Date());

function Totals({ budget, money }: { budget: BudgetDto; money: (minor: number) => string }) {
  const t = useTranslations('budget');
  const { plannedMinor, actualMinor, remainingMinor, paidMinor, scheduledMinor } = budget.totals;
  const over = remainingMinor < 0;
  const cells = [
    { label: t('totals.planned'), value: plannedMinor },
    { label: t('totals.actual'), value: actualMinor },
    {
      label: over ? t('totals.over') : t('totals.remaining'),
      value: Math.abs(remainingMinor),
      danger: over,
    },
    { label: t('totals.paid'), value: paidMinor },
    { label: t('totals.scheduled'), value: scheduledMinor },
  ];
  const percent = plannedMinor > 0 ? Math.round((actualMinor / plannedMinor) * 100) : 0;
  return (
    <section aria-label={t('totals.label')}>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-3 border-y border-line-strong py-4 md:grid-cols-5">
        {cells.map((cell) => (
          <div key={cell.label} className="min-w-0 last:max-md:col-span-2">
            <dt className={cx('text-caption', cell.danger ? 'text-danger' : 'text-text-muted')}>
              {cell.label}
            </dt>
            <dd
              className={cx(
                'font-display text-display-s break-words lining-nums tabular-nums',
                cell.danger && 'text-danger',
              )}
            >
              {money(cell.value)}
            </dd>
          </div>
        ))}
      </dl>
      {plannedMinor > 0 ? (
        <div className="mt-2">
          <Meter yes={actualMinor} total={plannedMinor} />
          <p className={cx('mt-1 text-caption', over ? 'text-danger' : 'text-text-muted')}>
            {t('totals.used', { percent })}
          </p>
        </div>
      ) : null}
    </section>
  );
}

const rowLayout =
  'grid w-full grid-cols-2 items-baseline gap-x-4 gap-y-0.5 py-2.5 text-left md:grid-cols-[minmax(0,1fr)_9rem_9rem]';

function Category({
  category,
  vendors,
  money,
  canWrite,
  onEdit,
}: {
  category: BudgetCategoryDto;
  vendors: ReadonlyMap<string, string>;
  money: (minor: number) => string;
  canWrite: boolean;
  onEdit: (editing: Editing) => void;
}) {
  const t = useTranslations('budget');
  const over = category.actualMinor - category.plannedMinor;
  const heading = `category-${category.id}`;
  return (
    <section aria-labelledby={heading}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-line-strong pb-1">
        <h2 id={heading} className="min-w-0 font-display text-display-s break-words">
          {category.name}
        </h2>
        {canWrite ? (
          <IconButton
            icon={Pencil}
            size="sm"
            label={t('editCategory', { name: category.name })}
            onClick={() => onEdit({ kind: 'category', category })}
          />
        ) : null}
        <p className="ml-auto flex flex-wrap items-center justify-end gap-x-3 text-small tabular-nums">
          {over > 0 && category.plannedMinor > 0 ? (
            <Badge tone="danger">{t('overBy', { amount: money(over) })}</Badge>
          ) : null}
          <span>
            <span className="text-text-muted">{t('planned')} </span>
            {money(category.plannedMinor)}
          </span>
          <span>
            <span className="text-text-muted">{t('actual')} </span>
            {money(category.actualMinor)}
          </span>
        </p>
      </div>
      <ul className="divide-y divide-line">
        {category.items.map((item) => {
          const vendor = item.vendorId ? vendors.get(item.vendorId) : undefined;
          const cells = (
            <>
              <span className="col-span-2 min-w-0 md:col-span-1">
                <span className="block break-words">{item.title}</span>
                {vendor || item.note ? (
                  <span className="block text-caption break-words text-text-muted">
                    {[vendor, item.note].filter(Boolean).join(' · ')}
                  </span>
                ) : null}
              </span>
              <span className="tabular-nums md:text-right">
                <span className="text-caption text-text-muted">{t('planned')} </span>
                {money(item.plannedMinor)}
              </span>
              <span className="text-right tabular-nums">
                <span className="text-caption text-text-muted">{t('actual')} </span>
                {item.actualMinor === null ? (
                  <span className="text-text-muted">{t('notYet')}</span>
                ) : (
                  money(item.actualMinor)
                )}
              </span>
            </>
          );
          return (
            <li key={item.id}>
              {canWrite ? (
                <button
                  type="button"
                  className={cx(rowLayout, 'cursor-pointer rounded-xs hover:bg-surface-sunken')}
                  onClick={() => onEdit({ kind: 'item', item, categoryId: item.categoryId })}
                >
                  {cells}
                </button>
              ) : (
                <div className={rowLayout}>{cells}</div>
              )}
            </li>
          );
        })}
      </ul>
      {canWrite ? (
        <Button
          variant="quiet"
          size="sm"
          icon={Plus}
          aria-label={t('addItemTo', { name: category.name })}
          onClick={() => onEdit({ kind: 'item', item: null, categoryId: category.id })}
        >
          {t('addItem')}
        </Button>
      ) : null}
    </section>
  );
}

function EmptyCategories({
  categories,
  open,
  onToggle,
  canWrite,
  onEdit,
}: {
  categories: BudgetCategoryDto[];
  open: boolean;
  onToggle: (open: boolean) => void;
  canWrite: boolean;
  onEdit: (editing: Editing) => void;
}) {
  const t = useTranslations('budget');
  return (
    <details open={open} onToggle={(e) => onToggle(e.currentTarget.open)} className="group">
      <summary className="flex min-h-11 cursor-pointer items-center gap-2 border-b border-line-strong [&::-webkit-details-marker]:hidden">
        <ChevronRight
          size={16}
          aria-hidden="true"
          className="shrink-0 text-text-muted group-open:rotate-90"
        />
        <span className="font-display text-display-s">{t('emptyCategories')}</span>
        <span className="text-small text-text-muted tabular-nums">{categories.length}</span>
      </summary>
      <ul className="divide-y divide-line">
        {categories.map((category) => (
          <li key={category.id} className="flex min-h-11 items-center gap-1 py-1">
            <h2 className="min-w-0 flex-1 break-words">{category.name}</h2>
            {canWrite ? (
              <>
                <IconButton
                  icon={Pencil}
                  size="sm"
                  label={t('editCategory', { name: category.name })}
                  onClick={() => onEdit({ kind: 'category', category })}
                />
                <IconButton
                  icon={Plus}
                  size="sm"
                  label={t('addItemTo', { name: category.name })}
                  onClick={() => onEdit({ kind: 'item', item: null, categoryId: category.id })}
                />
              </>
            ) : null}
          </li>
        ))}
      </ul>
    </details>
  );
}

export function BudgetScreen({
  weddingId,
  timezone,
  initial,
}: {
  weddingId: string;
  timezone: string;
  initial: BudgetDto;
}) {
  const t = useTranslations('budget');
  const tc = useTranslations('common');
  const client = useQueryClient();
  const queryKey = ['budget', weddingId];
  const query = useQuery({
    queryKey,
    queryFn: ({ signal }) => api<BudgetDto>(`/weddings/${weddingId}/budget`, { signal }),
    initialData: initial,
  });
  const budget = query.data;
  const canWrite = budget.canWrite && budget.included;
  const money = useMoney(budget.currency);
  const [tab, setTab] = useState('items');
  const [editing, setEditing] = useState<Editing | null>(null);
  const [showEmpty, setShowEmpty] = useState(false);
  const today = todayIn(timezone);

  const paid = useMutation({
    // Offline, fail and say so: a paused save only spins.
    networkMode: 'always',
    mutationFn: (payment: PaymentDto) =>
      api(`/weddings/${weddingId}/budget/payments/${payment.id}`, {
        method: 'PATCH',
        body: { status: 'paid' },
      }),
    onSuccess: () => client.invalidateQueries({ queryKey }),
  });

  // Thirteen starting categories with nothing in them would bury what has been entered.
  const filled = budget.categories.filter((c) => c.items.length > 0);
  const empty = budget.categories.filter((c) => c.items.length === 0);
  const vendorNames = new Map(budget.vendors.map((v) => [v.id, v.name]));
  const payments = sortPayments(budget.vendors.flatMap((v) => v.payments));
  const hasItems = budget.categories.some((c) => c.items.length > 0);
  const paymentProps = {
    vendors: budget.vendors,
    money,
    today,
    canWrite,
    busyId: paid.isPending ? paid.variables.id : null,
    onEdit: (payment: PaymentDto) =>
      setEditing({ kind: 'payment', payment, vendorId: payment.vendorId }),
    onPaid: (payment: PaymentDto) => paid.mutate(payment),
  };
  const addVendor = () => setEditing({ kind: 'vendor', vendor: null });
  const addPayment = (vendorId: string) => setEditing({ kind: 'payment', payment: null, vendorId });
  const dialog = { weddingId, currency: budget.currency, onClose: () => setEditing(null) };

  return (
    <div className="grid grid-cols-1 gap-6">
      <PageHeader title={t('title')} description={t('description')} className="mb-0" />
      {!budget.included ? (
        <Notice tone="info" action={<UpgradeLink from="budget" />}>
          {t('notIncluded')}
        </Notice>
      ) : !budget.canWrite ? (
        <Notice tone="info">{t('readOnly')}</Notice>
      ) : null}
      {query.isError ? (
        <Notice
          tone="warn"
          action={
            <Button size="sm" onClick={() => void query.refetch()}>
              {tc('retry')}
            </Button>
          }
        >
          {tc('errorBody')}
        </Notice>
      ) : null}

      <Totals budget={budget} money={money} />

      <Tabs value={tab} onValueChange={setTab}>
        <TabList aria-label={t('tabsLabel')}>
          <Tab value="items">{t('tabs.items')}</Tab>
          <Tab value="vendors" count={budget.vendors.length}>
            {t('tabs.vendors')}
          </Tab>
          <Tab value="payments" count={payments.length}>
            {t('tabs.payments')}
          </Tab>
        </TabList>

        <TabPanel value="items" className="grid grid-cols-1 gap-8 pt-6">
          {!hasItems && canWrite && budget.categories.length > 0 ? (
            <EmptyState
              className="py-0"
              ornament={<Sprig />}
              title={t('itemsEmptyTitle')}
              description={t('itemsEmptyBody')}
              action={
                <Button
                  variant="primary"
                  icon={Plus}
                  onClick={() =>
                    setEditing({
                      kind: 'item',
                      item: null,
                      categoryId: budget.categories[0]!.id,
                    })
                  }
                >
                  {t('addItem')}
                </Button>
              }
            />
          ) : null}
          {budget.categories.length === 0 ? (
            <p className="text-text-muted">{t('noCategories')}</p>
          ) : null}
          {filled.map((category) => (
            <Category
              key={category.id}
              category={category}
              vendors={vendorNames}
              money={money}
              canWrite={canWrite}
              onEdit={setEditing}
            />
          ))}
          {empty.length > 0 ? (
            <EmptyCategories
              categories={empty}
              open={showEmpty}
              onToggle={setShowEmpty}
              canWrite={canWrite}
              onEdit={setEditing}
            />
          ) : null}
          {canWrite ? (
            <Button
              icon={Plus}
              className="justify-self-start"
              onClick={() => {
                setShowEmpty(true);
                setEditing({ kind: 'category', category: null });
              }}
            >
              {t('addCategory')}
            </Button>
          ) : null}
        </TabPanel>

        <TabPanel value="vendors" className="grid grid-cols-1 gap-4 pt-6">
          {budget.vendors.length === 0 ? (
            <EmptyState
              className="py-0"
              title={t('vendors.emptyTitle')}
              description={t('vendors.emptyBody')}
              action={
                canWrite ? (
                  <Button variant="primary" icon={Plus} onClick={addVendor}>
                    {t('vendors.add')}
                  </Button>
                ) : null
              }
            />
          ) : (
            <>
              {canWrite ? (
                <Button icon={Plus} className="justify-self-start" onClick={addVendor}>
                  {t('vendors.add')}
                </Button>
              ) : null}
              <ul className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                {budget.vendors.map((vendor) => (
                  <VendorCard
                    key={vendor.id}
                    weddingId={weddingId}
                    vendor={vendor}
                    canWrite={canWrite}
                    onEdit={() => setEditing({ kind: 'vendor', vendor })}
                    onAddPayment={() => addPayment(vendor.id)}
                    payments={paymentProps}
                  />
                ))}
              </ul>
            </>
          )}
        </TabPanel>

        <TabPanel value="payments" className="grid grid-cols-1 gap-4 pt-6">
          {budget.vendors.length === 0 ? (
            <EmptyState
              className="py-0"
              title={t('payments.emptyTitle')}
              description={t('payments.needVendor')}
              action={
                canWrite ? (
                  <Button variant="primary" icon={Plus} onClick={addVendor}>
                    {t('vendors.add')}
                  </Button>
                ) : null
              }
            />
          ) : payments.length === 0 ? (
            <EmptyState
              className="py-0"
              title={t('payments.emptyTitle')}
              description={t('payments.emptyBody')}
              action={
                canWrite ? (
                  <Button
                    variant="primary"
                    icon={Plus}
                    onClick={() => addPayment(budget.vendors[0]!.id)}
                  >
                    {t('payments.add')}
                  </Button>
                ) : null
              }
            />
          ) : (
            <>
              {canWrite ? (
                <Button
                  icon={Plus}
                  className="justify-self-start"
                  onClick={() => addPayment(budget.vendors[0]!.id)}
                >
                  {t('payments.add')}
                </Button>
              ) : null}
              <PaymentList {...paymentProps} payments={payments} showVendor />
            </>
          )}
        </TabPanel>
      </Tabs>

      {editing?.kind === 'category' ? (
        <CategoryDialog {...dialog} category={editing.category} />
      ) : null}
      {editing?.kind === 'item' ? (
        <ItemDialog
          {...dialog}
          item={editing.item}
          categoryId={editing.categoryId}
          categories={budget.categories}
          vendors={budget.vendors}
        />
      ) : null}
      {editing?.kind === 'vendor' ? <VendorDialog {...dialog} vendor={editing.vendor} /> : null}
      {editing?.kind === 'payment' ? (
        <PaymentDialog
          {...dialog}
          payment={editing.payment}
          vendorId={editing.vendorId}
          vendors={budget.vendors}
        />
      ) : null}
    </div>
  );
}
