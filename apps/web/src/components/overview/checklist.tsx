import type { OverviewDto } from '@wp/core/contracts/wedding';
import { Check } from 'lucide-react';
import Link from 'next/link';
import { ButtonLink } from '@/components/ui/button';
import { cx } from '@/components/ui/cx';

export type ChecklistKey = OverviewDto['checklist'][number]['key'];

export interface ChecklistStep {
  key: ChecklistKey;
  done: boolean;
  title: string;
  detail: string;
  /** Where the step is done; absent while that section is not there for this person. */
  href?: string;
  action?: string;
}

export function Checklist({ steps }: { steps: readonly ChecklistStep[] }) {
  // Only what can be done from here gets a button: one primary, one in reserve.
  const open = steps.filter((step) => !step.done && step.href);
  return (
    <ol>
      {steps.map((step) => {
        const rank = open.indexOf(step);
        return (
          <li
            key={step.key}
            className="relative flex min-h-16 items-center gap-4 border-b border-line py-3"
          >
            <span
              aria-hidden="true"
              className={cx(
                'flex size-5 shrink-0 items-center justify-center rounded-full border',
                step.done
                  ? 'border-accent bg-accent text-text-on-ink'
                  : rank === 0
                    ? 'border-2 border-text'
                    : 'border-control',
              )}
            >
              {step.done ? <Check size={14} /> : null}
            </span>
            <span className="min-w-0 flex-1">
              {step.href && (step.done || rank > 1) ? (
                <Link
                  href={step.href}
                  className={cx(
                    'block rounded-s text-body-touch after:absolute after:inset-0 hover:underline hover:decoration-line-strong hover:underline-offset-3',
                    step.done ? 'text-text-muted' : 'font-medium',
                  )}
                >
                  {step.title}
                </Link>
              ) : (
                <span
                  className={cx(
                    'block text-body-touch',
                    step.done ? 'text-text-muted' : 'font-medium',
                  )}
                >
                  {step.title}
                </span>
              )}
              <span className="block text-small text-text-muted tabular-nums">{step.detail}</span>
            </span>
            {!step.done && step.href && rank < 2 ? (
              <ButtonLink
                href={step.href}
                size="sm"
                variant={rank === 0 ? 'primary' : 'secondary'}
                className="max-w-36 text-center !whitespace-normal"
              >
                {step.action ?? step.title}
              </ButtonLink>
            ) : null}
          </li>
        );
      })}
    </ol>
  );
}
