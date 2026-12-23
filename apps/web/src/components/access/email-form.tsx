'use client';

import { useTranslations } from 'next-intl';
import { useState, type FormEvent, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { InlineError } from '@/components/ui/inline-error';
import { Input } from '@/components/ui/input';
import { checkEmail } from '@/lib/validation';
import { useProblemText } from './problem-text';

/** One address and a button: every invitation starts here. */
export function EmailForm({
  label,
  hint,
  submitLabel,
  onSubmit,
  children,
  autoFocus,
}: {
  label: string;
  hint?: ReactNode;
  submitLabel: string;
  onSubmit: (email: string) => Promise<unknown>;
  /** More fields of the same invitation, shown under the address. */
  children?: ReactNode;
  autoFocus?: boolean;
}) {
  const t = useTranslations('access.invites');
  const problem = useProblemText();
  const [email, setEmail] = useState('');
  const [invalid, setInvalid] = useState<'emailRequired' | 'emailInvalid' | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    const found = checkEmail(email) as typeof invalid;
    setInvalid(found);
    setFailure(null);
    if (found) {
      event.currentTarget.querySelector('input')?.focus();
      return;
    }
    setBusy(true);
    try {
      await onSubmit(email.trim());
      setEmail('');
    } catch (error) {
      setFailure(problem(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={(event) => void submit(event)} method="post" noValidate className="grid gap-3">
      {failure ? <InlineError>{failure}</InlineError> : null}
      <Field label={label} hint={hint} error={invalid ? t(invalid) : null}>
        <Input
          type="email"
          inputMode="email"
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          autoFocus={autoFocus}
          value={email}
          onChange={(event) => {
            setEmail(event.target.value);
            setInvalid(null);
          }}
        />
      </Field>
      {children}
      <div>
        <Button type="submit" variant="primary" loading={busy}>
          {submitLabel}
        </Button>
      </div>
    </form>
  );
}
