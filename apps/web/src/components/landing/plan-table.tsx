/** Plan comparison. Every number and tick comes from the plan configuration. */
import type { Locale } from '@wp/config/locales';
import type { PlanKey, PlanSeed } from '@wp/config/plans';
import { Check, Minus } from 'lucide-react';
import { getTranslations } from 'next-intl/server';
import { cx } from '@/components/ui/cx';
import { sales } from '@/lib/server/sales';
import { features as releases, freeLabel, plan, priceLabel } from './site';

type Value = boolean | number | null;

interface Row {
  key: string;
  value: (key: PlanKey) => Value;
}

type LimitName = keyof PlanSeed['limits'];

function coupleRows(sold: readonly PlanSeed[]): Row[] {
  const on = releases();
  const limit = (name: LimitName) => (key: PlanKey) => plan(key, sold).limits[name];
  const has = (name: 'pdfExport' | 'seatingRules' | 'budget' | 'timeline') => (key: PlanKey) =>
    plan(key, sold).features[name];
  return [
    { key: 'guests', value: () => true },
    { key: 'site', value: () => true },
    { key: 'tables', value: limit('maxTables') },
    ...(on.aiAssistant ? [{ key: 'ai', value: limit('aiGenerations') }] : []),
    { key: 'pdf', value: has('pdfExport') },
    { key: 'rules', value: has('seatingRules') },
    ...(on.budget ? [{ key: 'budget', value: has('budget') }] : []),
    ...(on.timeline ? [{ key: 'timeline', value: has('timeline') }] : []),
    { key: 'watermark', value: (key) => !plan(key, sold).features.watermark },
  ];
}

function studioRows(sold: readonly PlanSeed[]): Row[] {
  const limit = (name: LimitName) => (key: PlanKey) => plan(key, sold).limits[name];
  return [
    { key: 'weddings', value: limit('maxActiveWeddings') },
    { key: 'team', value: limit('teamSize') },
    { key: 'couplesFull', value: () => true },
    { key: 'hallTemplates', value: (key) => plan(key, sold).features.hallTemplates },
    ...(releases().studioBranding
      ? [
          { key: 'branding', value: (key: PlanKey) => plan(key, sold).features.studioBranding },
          { key: 'poweredBy', value: (key: PlanKey) => plan(key, sold).features.hidePoweredBy },
        ]
      : []),
  ];
}

const COLUMNS = {
  couple: [
    { key: 'couple_free', name: 'planFree' },
    { key: 'couple_full', name: 'planFull' },
  ],
  studio: [
    { key: 'studio_start', name: 'planStart' },
    { key: 'studio_pro', name: 'planPro' },
    { key: 'studio_brand', name: 'planBrand' },
  ],
} as const;

export async function PlanTable({
  locale,
  audience,
}: {
  locale: Locale;
  audience: 'couple' | 'studio';
}) {
  const t = await getTranslations({ locale, namespace: 'landing.pricing' });
  const columns = COLUMNS[audience];
  const { plans: sold, state } = await sales();
  const rows = audience === 'couple' ? coupleRows(sold) : studioRows(sold);
  const annual = releases().annualBilling;

  const price = (key: PlanKey) => {
    if (key === 'couple_free')
      return { amount: state === 'down' ? null : freeLabel(locale), note: t('free0') };
    const interval = audience === 'couple' ? 'once' : 'month';
    const yearly = annual && audience === 'studio' ? priceLabel(locale, key, 'year', sold) : null;
    const amount = priceLabel(locale, key, interval, sold);
    return {
      amount,
      note: amount
        ? t(audience === 'couple' ? 'once' : 'monthly')
        : yearly
          ? null
          : t(state === 'off' ? 'notForSale' : 'noPrice'),
      yearly: yearly ? t(amount ? 'yearly' : 'annualOnly', { price: yearly }) : null,
    };
  };

  const cell = (value: Value) => {
    if (typeof value === 'boolean') {
      const Icon = value ? Check : Minus;
      return (
        <>
          <Icon
            size={18}
            aria-hidden="true"
            className={value ? 'mx-auto text-accent' : 'mx-auto text-control'}
          />
          <span className="sr-only">{t(value ? 'yes' : 'no')}</span>
        </>
      );
    }
    if (value === null) return <span className="text-small">{t('unlimited')}</span>;
    return <span className="font-display text-display-s lining-nums">{value}</span>;
  };

  // Three prices side by side do not fit a phone next to the row names, so there each name
  // takes a line of its own. The roles keep it a table once the display changes.
  const stacked = columns.length === 3;
  const block = stacked ? 'max-[30rem]:block' : undefined;
  const line = stacked ? 'max-[30rem]:grid max-[30rem]:grid-cols-3' : undefined;

  return (
    <table role="table" className={cx('w-full table-fixed border-collapse', block)}>
      <caption className="sr-only">
        {t(audience === 'couple' ? 'couplesCaption' : 'studiosCaption')}
      </caption>
      <thead role="rowgroup" className={block}>
        <tr role="row" className={cx('border-b border-line-strong align-bottom', line)}>
          <th
            role="columnheader"
            scope="col"
            className={cx('w-[37%] pb-4 text-left', stacked && 'max-[30rem]:hidden')}
          >
            <span className="sr-only">{t('feature')}</span>
          </th>
          {columns.map((column) => {
            const { amount, note, yearly } = price(column.key);
            return (
              <th
                key={column.key}
                role="columnheader"
                scope="col"
                className="px-1 pb-4 font-normal max-[22rem]:px-0"
              >
                <span className="block text-small text-text-secondary max-[22rem]:text-caption">
                  {t(column.name)}
                </span>
                {amount ? (
                  <span className="block font-display text-display-s whitespace-nowrap lining-nums md:text-display-l">
                    {amount}
                  </span>
                ) : null}
                {note ? (
                  <span className="block text-micro wrap-anywhere text-text-muted md:text-caption">
                    {note}
                  </span>
                ) : null}
                {yearly ? (
                  <span className="block text-micro text-text-muted md:text-caption">{yearly}</span>
                ) : null}
              </th>
            );
          })}
        </tr>
      </thead>
      <tbody role="rowgroup" className={block}>
        {rows.map((row) => (
          <tr key={row.key} role="row" className={cx('border-b border-line', line)}>
            <th
              role="rowheader"
              scope="row"
              className={cx(
                'py-3 pr-2 text-left text-small font-normal md:text-body-touch',
                stacked && 'max-[30rem]:col-span-3 max-[30rem]:pb-0',
              )}
            >
              {t(`rows.${row.key}`)}
            </th>
            {columns.map((column) => (
              <td key={column.key} role="cell" className="px-1 py-3 text-center">
                {cell(row.value(column.key))}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
