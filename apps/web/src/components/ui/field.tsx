'use client';

import { AlertCircle } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { createContext, useContext, useId, type ReactNode } from 'react';
import { cx } from './cx';

interface FieldContextValue {
  id: string;
  describedBy: string | undefined;
  invalid: boolean;
  required: boolean;
}

const FieldContext = createContext<FieldContextValue | null>(null);

/** Attributes a control takes from its surrounding Field. Explicit props win. */
export function useFieldProps(props: {
  id?: string;
  required?: boolean;
  'aria-describedby'?: string;
  'aria-invalid'?: boolean | 'true' | 'false' | 'grammar' | 'spelling';
}) {
  const field = useContext(FieldContext);
  return {
    id: props.id ?? field?.id,
    required: props.required ?? field?.required,
    'aria-describedby': props['aria-describedby'] ?? field?.describedBy,
    'aria-invalid': props['aria-invalid'] ?? (field?.invalid || undefined),
  };
}

export interface FieldProps {
  label: ReactNode;
  /** Muted text under the control. */
  hint?: ReactNode;
  /** Says what to do; turns the control invalid. */
  error?: ReactNode;
  required?: boolean;
  /** Marks the field as one that may stay empty. */
  optional?: boolean;
  /** Extra element on the label row, e.g. a "forgot password" link. */
  aside?: ReactNode;
  className?: string;
  children: ReactNode;
}

export function Field(props: FieldProps) {
  const { label, hint, error, required = false, optional, aside, className, children } = props;
  const t = useTranslations('common');
  const id = useId();
  const describedBy = [error ? `${id}-error` : null, hint ? `${id}-hint` : null]
    .filter(Boolean)
    .join(' ');
  return (
    <FieldContext.Provider
      value={{ id, describedBy: describedBy || undefined, invalid: Boolean(error), required }}
    >
      <div className={cx('relative grid content-start gap-1.5', className)}>
        <label htmlFor={id} className={cx('text-small text-text-secondary', aside && 'pr-36')}>
          {label}
          {optional ? <span className="text-text-muted"> · {t('optional')}</span> : null}
        </label>
        {children}
        {error ? <FieldError id={`${id}-error`}>{error}</FieldError> : null}
        {hint ? (
          <p id={`${id}-hint`} className="text-caption text-text-muted">
            {hint}
          </p>
        ) : null}
        {/* Sits on the label row but comes after the control, so Tab goes to the control first. */}
        {aside ? (
          <div className="absolute top-0 right-0 flex h-4.5 items-center">{aside}</div>
        ) : null}
      </div>
    </FieldContext.Provider>
  );
}

export function FieldError({ id, children }: { id?: string; children: ReactNode }) {
  return (
    <p id={id} className="flex items-start gap-1.5 text-caption text-danger">
      <AlertCircle size={14} aria-hidden="true" className="mt-px" />
      <span>{children}</span>
    </p>
  );
}

/** Shared look of text-like controls. 16px text on touch keeps iOS from zooming. */
export const controlClass = cx(
  'w-full min-w-0 rounded-m border border-control bg-surface px-3 text-input text-text transition-colors md:pointer-fine:text-body',
  // Fields are outlined in control (3:1 on every ground); line-strong stays for decorative rules.
  'hover:border-text-secondary disabled:cursor-not-allowed disabled:opacity-45 disabled:hover:border-control',
  // `:read-only` would also match every select and button.
  'aria-invalid:border-danger [&[readonly]]:bg-surface-sunken',
);
export const controlHeight = 'h-11 md:pointer-fine:h-10';
