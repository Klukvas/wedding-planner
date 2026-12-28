'use client';

import * as RadixSelect from '@radix-ui/react-select';
import { Check, ChevronDown } from 'lucide-react';
import { useState } from 'react';
import { cx } from './cx';
import { controlClass, controlHeight, useFieldProps } from './field';
import { useNonce } from './nonce';
import { useMediaQuery } from './use-media-query';

export interface SelectOption {
  value: string;
  label: string;
  disabled?: boolean;
}

export interface SelectProps {
  options: readonly SelectOption[];
  wrapOptions?: boolean;
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  /** Shown while nothing is chosen. */
  placeholder?: string;
  name?: string;
  id?: string;
  disabled?: boolean;
  required?: boolean;
  className?: string;
  'aria-label'?: string;
  'aria-describedby'?: string;
  'aria-invalid'?: boolean;
}

/** The phone's own picker on touch screens, a popover list with a mouse. */
export function Select(props: SelectProps) {
  const { options, value, defaultValue, onValueChange, placeholder, name, disabled, className } =
    props;
  const field = useFieldProps(props);
  const desktop = useMediaQuery('(min-width: 56.25rem) and (pointer: fine)');
  const [inner, setInner] = useState(defaultValue ?? '');
  const nonce = useNonce();
  const current = value ?? inner;
  const change = (next: string) => {
    setInner(next);
    onValueChange?.(next);
  };
  const look = cx(controlClass, controlHeight, 'pr-9 text-left', !current && 'text-text-muted');
  const chevron = (
    <ChevronDown
      size={16}
      aria-hidden="true"
      className="pointer-events-none absolute inset-y-0 right-3 my-auto text-text-secondary"
    />
  );

  if (!desktop) {
    return (
      <span className={cx('relative block', className)}>
        <select
          {...field}
          name={name}
          disabled={disabled}
          aria-label={props['aria-label']}
          value={current}
          onChange={(event) => change(event.target.value)}
          className={cx(look, 'appearance-none truncate')}
        >
          {placeholder !== undefined ? (
            <option value="" disabled>
              {placeholder}
            </option>
          ) : null}
          {options.map((option) => (
            <option key={option.value} value={option.value} disabled={option.disabled}>
              {option.label}
            </option>
          ))}
        </select>
        {chevron}
      </span>
    );
  }

  return (
    <span className={cx('relative block', className)}>
      <RadixSelect.Root
        value={current}
        onValueChange={change}
        name={name}
        disabled={disabled}
        required={field.required}
      >
        <RadixSelect.Trigger
          id={field.id}
          aria-describedby={field['aria-describedby']}
          aria-invalid={field['aria-invalid']}
          aria-label={props['aria-label']}
          className={cx(look, 'flex items-center data-placeholder:text-text-muted')}
        >
          <span className="truncate">
            <RadixSelect.Value placeholder={placeholder} />
          </span>
        </RadixSelect.Trigger>
        {chevron}
        <RadixSelect.Portal>
          <RadixSelect.Content
            position="popper"
            sideOffset={4}
            className={cx(
              'anim-pop z-50 max-h-(--radix-select-content-available-height) overflow-hidden rounded-l border border-line-strong bg-surface p-1 shadow-lift',
              props.wrapOptions
                ? 'w-(--radix-select-trigger-width) max-w-(--radix-select-content-available-width)'
                : 'min-w-(--radix-select-trigger-width)',
            )}
          >
            <RadixSelect.Viewport nonce={nonce}>
              {options.map((option) => (
                <RadixSelect.Item
                  key={option.value}
                  value={option.value}
                  disabled={option.disabled}
                  className={cx(
                    'relative flex cursor-pointer items-center rounded-s pr-9 pl-2 text-body outline-none select-none data-disabled:opacity-45 data-highlighted:bg-surface-sunken',
                    props.wrapOptions ? 'min-h-8 py-1 wrap-anywhere whitespace-normal' : 'h-8',
                  )}
                >
                  <RadixSelect.ItemText>{option.label}</RadixSelect.ItemText>
                  <RadixSelect.ItemIndicator className="absolute right-2 text-accent">
                    <Check size={16} aria-hidden="true" />
                  </RadixSelect.ItemIndicator>
                </RadixSelect.Item>
              ))}
            </RadixSelect.Viewport>
          </RadixSelect.Content>
        </RadixSelect.Portal>
      </RadixSelect.Root>
    </span>
  );
}
