import { AlertCircle, CheckCircle2, Info, TriangleAlert } from 'lucide-react';
import type { ReactNode, Ref } from 'react';
import { cx } from './cx';

const TONES = {
  danger: [AlertCircle, 'bg-danger-soft text-danger'],
  warn: [TriangleAlert, 'bg-warn-soft text-warn'],
  ok: [CheckCircle2, 'bg-accent-soft text-accent-soft-text'],
  info: [Info, 'bg-surface-sunken text-text-secondary'],
} as const;

/** A message inside the region it concerns. */
export function Notice({
  tone = 'info',
  children,
  action,
  className,
  ...props
}: {
  tone?: keyof typeof TONES;
  children: ReactNode;
  action?: ReactNode;
  className?: string;
  role?: 'alert' | 'status';
  ref?: Ref<HTMLDivElement>;
  tabIndex?: number;
}) {
  const [Icon, look] = TONES[tone];
  return (
    <div className={cx('flex items-start gap-2 rounded-m px-3 py-2.5', look, className)} {...props}>
      <Icon size={16} aria-hidden="true" className="mt-0.5" />
      <div className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <div className="min-w-0 text-small wrap-anywhere">{children}</div>
        {action}
      </div>
    </div>
  );
}

/** A failure of the whole region or form; announced at once. */
export function InlineError(props: {
  children: ReactNode;
  action?: ReactNode;
  className?: string;
  ref?: Ref<HTMLDivElement>;
}) {
  return <Notice tone="danger" role="alert" tabIndex={-1} {...props} />;
}
