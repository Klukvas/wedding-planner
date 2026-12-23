'use client';

import { useState, type ReactNode } from 'react';
import { Field } from '@/components/ui/field';
import { Input, Textarea } from '@/components/ui/input';

/**
 * A field of an autosaved form. While it has the focus it shows what is being typed, so a save
 * coming back with the text trimmed never moves the cursor.
 */
export function TextField({
  label,
  value,
  onValueChange,
  max,
  rows,
  placeholder,
  hint,
  error,
  type = 'text',
  inputMode,
  onBlur,
}: {
  label: ReactNode;
  value: string;
  onValueChange: (value: string) => void;
  max: number;
  /** Given, the field is a textarea. */
  rows?: number;
  placeholder?: string;
  hint?: ReactNode;
  error?: ReactNode;
  type?: 'text' | 'url' | 'tel';
  inputMode?: 'text' | 'url' | 'tel';
  onBlur?: () => void;
}) {
  const [typed, setTyped] = useState<string | null>(null);
  const shown = typed ?? value;
  const common = {
    value: shown,
    maxLength: max,
    placeholder,
    onFocus: () => setTyped(value),
    onBlur: () => {
      setTyped(null);
      onBlur?.();
    },
    onChange: (event: { target: { value: string } }) => {
      setTyped(event.target.value);
      onValueChange(event.target.value);
    },
  };
  return (
    <Field
      label={label}
      hint={hint}
      error={error}
      aside={
        max >= 100 && shown.length > max * 0.6 ? (
          <span className="text-caption text-text-muted tabular-nums" aria-hidden="true">
            {shown.length}/{max}
          </span>
        ) : null
      }
    >
      {rows ? (
        <Textarea rows={rows} {...common} />
      ) : (
        <Input type={type} inputMode={inputMode} {...common} />
      )}
    </Field>
  );
}
