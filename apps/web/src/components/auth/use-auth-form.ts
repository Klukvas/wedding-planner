'use client';

import { useTranslations } from 'next-intl';
import { useRef, useState, type FormEvent } from 'react';
import { LIMITS } from '@wp/config/limits';
import type { FieldProblem } from '@/lib/validation';
import type { ApiError } from '@/lib/api/client';
import { useErrorText } from '@/lib/query/use-error-text';

type Problems = Record<string, FieldProblem | null>;

/**
 * Uncontrolled form, so password managers and autofill work untouched. Checks run on submit
 * and the first field that needs attention takes focus.
 */
export function useAuthForm(options: {
  check: (data: FormData) => Problems;
  send: (data: FormData) => Promise<void>;
  /** Field to return to after the server refused. */
  focusOnFailure?: string;
}) {
  const t = useTranslations('auth.errors');
  const errorText = useErrorText();
  const form = useRef<HTMLFormElement>(null);
  const [problems, setProblems] = useState<Problems>({});
  const [failure, setFailure] = useState<{ code: ApiError['code']; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const focus = (name: string) => {
    const control = form.current?.elements.namedItem(name);
    if (control instanceof HTMLInputElement) control.focus();
  };

  const onSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    const data = new FormData(event.currentTarget);
    const found = options.check(data);
    setProblems(found);
    setFailure(null);
    const first = Object.keys(found).find((name) => found[name]);
    if (first) return focus(first);
    setBusy(true);
    try {
      await options.send(data);
      // Stays busy: the page is about to change.
    } catch (error) {
      const code = (error as ApiError).code ?? 'internal_error';
      setFailure({ code, text: errorText(error) });
      setBusy(false);
      if (options.focusOnFailure) focus(options.focusOnFailure);
    }
  };

  /** Props of one field: its message, and clearing it as soon as the person types. */
  const field = (name: string) => {
    const problem = problems[name];
    return {
      error: problem ? t(problem, { min: LIMITS.passwordMinLength }) : undefined,
    };
  };
  const onChange = (event: FormEvent<HTMLFormElement>) => {
    const { name } = event.target as HTMLInputElement;
    if (problems[name]) setProblems((current) => ({ ...current, [name]: null }));
  };

  return {
    formProps: {
      ref: form,
      onSubmit: (event: FormEvent<HTMLFormElement>) => void onSubmit(event),
      onChange,
      noValidate: true,
      // Never used by the script; keeps credentials out of the address bar if it fails to load.
      method: 'post',
      className: 'grid gap-4',
    },
    field,
    failure,
    busy,
    setBusy,
  };
}

export const text = (data: FormData, name: string): string => {
  const value = data.get(name);
  return typeof value === 'string' ? value : '';
};
