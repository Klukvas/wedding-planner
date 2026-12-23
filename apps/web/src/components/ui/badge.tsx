import { Check, Clock, Minus, X, type LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { cx } from './cx';

export type BadgeTone = 'neutral' | 'ok' | 'warn' | 'danger';

const TONES: Record<BadgeTone, string> = {
  neutral: 'bg-surface-sunken text-text-secondary',
  ok: 'bg-accent-soft text-accent-soft-text',
  warn: 'bg-warn-soft text-warn',
  danger: 'bg-danger-soft text-danger',
};

/** Always a word: the tone only supports it. */
export function Badge({
  tone = 'neutral',
  children,
  className,
}: {
  tone?: BadgeTone;
  children: ReactNode;
  className?: string;
}) {
  return (
    <span
      className={cx(
        'inline-block rounded-s px-2 py-0.5 text-caption font-normal whitespace-nowrap',
        TONES[tone],
        className,
      )}
    >
      {children}
    </span>
  );
}

/** Outlined mark next to a name: age group, "+1". */
export function Tag({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <span
      className={cx(
        'inline-block rounded-xs border border-line-strong px-1.5 align-middle text-micro font-normal whitespace-nowrap text-text-muted tabular-nums',
        className,
      )}
    >
      {children}
    </span>
  );
}

export type ResponseState = 'yes' | 'no' | 'waiting' | 'notInvited';

const STATES: Record<ResponseState, [LucideIcon, string]> = {
  yes: [Check, 'text-accent'],
  no: [X, 'text-danger'],
  waiting: [Clock, 'text-warn'],
  notInvited: [Minus, 'text-text-muted'],
};

/** Icon plus word; the word comes from common.response.<state>. */
export function ResponseStatus({ state, label }: { state: ResponseState; label: string }) {
  const [Icon, tone] = STATES[state];
  return (
    <span className={cx('inline-flex items-center gap-1.5 text-small whitespace-nowrap', tone)}>
      <Icon size={14} aria-hidden="true" />
      {label}
    </span>
  );
}
