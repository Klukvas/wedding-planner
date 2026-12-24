'use client';

import { HELPER_SECTIONS, type HelperSection } from '@wp/core/policy';
import { useTranslations } from 'next-intl';
import { Checkbox } from '@/components/ui/checkbox';

/** What a helper may open. Health data stands apart and is never ticked for them. */
export function SectionChecks({
  value,
  onChange,
  legend,
  disabled,
}: {
  value: readonly HelperSection[];
  onChange: (value: HelperSection[]) => void;
  legend: string;
  disabled?: boolean;
}) {
  const t = useTranslations('access.sections');
  const box = (section: HelperSection) => (
    <Checkbox
      key={section}
      label={t(`${section}.label`)}
      hint={t(`${section}.hint`)}
      checked={value.includes(section)}
      disabled={disabled}
      onChange={(event) =>
        onChange(
          HELPER_SECTIONS.filter((item) =>
            item === section ? event.target.checked : value.includes(item),
          ),
        )
      }
    />
  );
  return (
    <fieldset className="min-w-0">
      <legend className="mb-1 text-small text-text-secondary">{legend}</legend>
      <div className="grid md:grid-cols-2 md:gap-x-6">
        {HELPER_SECTIONS.filter((section) => section !== 'dietary').map(box)}
      </div>
      <div className="mt-2 border-t border-line pt-2">{box('dietary')}</div>
    </fieldset>
  );
}
