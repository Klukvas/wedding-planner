'use client';

import { Eye, EyeOff, Search, X } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState, type InputHTMLAttributes, type Ref, type TextareaHTMLAttributes } from 'react';
import { cx } from './cx';
import { controlClass, controlHeight, useFieldProps } from './field';

export type InputProps = InputHTMLAttributes<HTMLInputElement> & { ref?: Ref<HTMLInputElement> };

export function Input({ className, ...props }: InputProps) {
  const field = useFieldProps(props);
  return <input className={cx(controlClass, controlHeight, className)} {...props} {...field} />;
}

export function Textarea({
  className,
  rows = 3,
  ...props
}: TextareaHTMLAttributes<HTMLTextAreaElement> & { ref?: Ref<HTMLTextAreaElement> }) {
  const field = useFieldProps(props);
  return (
    <textarea
      rows={rows}
      className={cx(controlClass, 'resize-y py-2.5 !text-input', className)}
      {...props}
      {...field}
    />
  );
}

/** Numbers are typed as people write them; the server turns them into E.164. */
export function PhoneInput(props: Omit<InputProps, 'type'>) {
  return (
    <Input
      type="tel"
      inputMode="tel"
      autoComplete="tel"
      maxLength={32}
      placeholder="+380 67 123 45 67"
      {...props}
    />
  );
}

export function PasswordInput({ className, ...props }: Omit<InputProps, 'type'>) {
  const t = useTranslations('common');
  const [shown, setShown] = useState(false);
  const Icon = shown ? EyeOff : Eye;
  return (
    <div className="relative">
      <Input
        type={shown ? 'text' : 'password'}
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        className={cx('pr-11', className)}
        {...props}
      />
      <button
        type="button"
        onClick={() => setShown((value) => !value)}
        aria-label={t('showPassword')}
        aria-pressed={shown}
        className="absolute inset-y-0 right-0 flex w-11 items-center justify-center rounded-m text-text-muted hover:text-text"
      >
        <Icon size={18} aria-hidden="true" />
      </button>
    </div>
  );
}

/** The one control allowed to rely on a placeholder: it needs `aria-label`. */
export function SearchInput({
  className,
  value,
  onValueChange,
  ...props
}: Omit<InputProps, 'type' | 'value' | 'onChange'> & {
  value: string;
  onValueChange: (value: string) => void;
  'aria-label': string;
}) {
  const t = useTranslations('common');
  return (
    <div className={cx('relative', className)}>
      <Search
        size={16}
        aria-hidden="true"
        className="pointer-events-none absolute inset-y-0 left-3 my-auto text-text-muted"
      />
      <Input
        type="search"
        enterKeyHint="search"
        value={value}
        onChange={(event) => onValueChange(event.target.value)}
        className="pr-11 pl-9 [&::-webkit-search-cancel-button]:hidden"
        {...props}
      />
      {value ? (
        <button
          type="button"
          onClick={() => onValueChange('')}
          aria-label={t('clear')}
          className="absolute inset-y-0 right-0 flex w-11 items-center justify-center rounded-m text-text-muted hover:text-text"
        >
          <X size={16} aria-hidden="true" />
        </button>
      ) : null}
    </div>
  );
}
