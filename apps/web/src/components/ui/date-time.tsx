'use client';

import { cx } from './cx';
import { Input, type InputProps } from './input';

// Native pickers: the phone's own wheel is better than anything drawn here. Values are the
// wall-clock strings the API takes (YYYY-MM-DD, HH:mm).
const native = 'appearance-none tabular-nums [&::-webkit-date-and-time-value]:text-left';

export function DateField({ className, ...props }: Omit<InputProps, 'type'>) {
  return <Input type="date" className={cx(native, 'min-w-40', className)} {...props} />;
}

export function TimeField({ className, ...props }: Omit<InputProps, 'type'>) {
  return <Input type="time" className={cx(native, 'min-w-28', className)} {...props} />;
}
