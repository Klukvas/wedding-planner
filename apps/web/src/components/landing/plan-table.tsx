/** Plan comparison. Every number and tick comes from the plan configuration. */
import type { Locale } from '@wp/config/locales';
import type { PlanKey, PlanSeed } from '@wp/config/plans';
import { Check, Minus } from 'lucide-react';
import { getTranslations } from 'next-intl/server';
import { features as releases, freeLabel, plan, priceLabel } from './site';
import { soldPlans } from './sold';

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
  const sold = await soldPlans();
  const rows = audience === 'couple' ? coupleRows(sold) : studioRows(sold);
  const annual = releases().annualBilling;

  const price = (key: PlanKey) => {
    if (key === 'couple_free') return { amount: freeLabel(locale), note: t('free0') };
    const interval = audience === 'couple' ? 'once' : 'month';
    const yearly = annual && audience === 'studio' ? priceLabel(locale, key, 'year', sold) : null;
    return {
      amount: priceLabel(locale, key, interval, sold),
      note: audience === 'couple' ? t('once') : t('monthly'),
      yearly: yearly ? t('yearly', { price: yearly }) : null,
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

  return (
    <table className="w-full table-fixed border-collapse">
      <caption className="sr-only">
        {t(audience === 'couple' ? 'couplesCaption' : 'studiosCaption')}
      </caption>
      <thead>
        <tr className="border-b border-line-strong align-bottom">
          <th scope="col" className="w-[37%] pb-4 text-left">
            <span className="sr-only">{t('feature')}</span>
          </th>
          {columns.map((column) => {
            const { amount, note, yearly } = price(column.key);
            return (
              <th key={column.key} scope="col" className="px-1 pb-4 font-normal">
                <span className="block text-small text-text-secondary">{t(column.name)}</span>
                <span className="block font-display text-display-s whitespace-nowrap lining-nums md:text-display-l">
                  {amount}
                </span>
                <span className="block text-micro text-text-muted md:text-caption">{note}</span>
                {yearly ? (
                  <span className="block text-micro text-text-muted md:text-caption">{yearly}</span>
                ) : null}
              </th>
            );
          })}
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={row.key} className="border-b border-line">
            <th
              scope="row"
              className="py-3 pr-2 text-left text-small font-normal md:text-body-touch"
            >
              {t(`rows.${row.key}`)}
            </th>
            {columns.map((column) => (
              <td key={column.key} className="px-1 py-3 text-center">
                {cell(row.value(column.key))}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
