'use client';

import { Check, Copy } from 'lucide-react';
import { useState } from 'react';
import type { SectionLabels } from './labels';
import css from './copy-button.module.css';

export function CopyButton({
  value,
  what,
  labels,
}: {
  value: string;
  /** Which detail is copied, for people who do not see the row it stands in. */
  what: string;
  labels: SectionLabels;
}) {
  const [status, setStatus] = useState<'idle' | 'copied' | 'failed'>('idle');
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setStatus('copied');
      setTimeout(() => setStatus('idle'), 2500);
    } catch {
      setStatus('failed');
    }
  };
  return (
    <>
      <button
        type="button"
        className={css.copy}
        onClick={copy}
        aria-label={`${labels.copy}: ${what}`}
      >
        {status === 'copied' ? (
          <Check size={16} aria-hidden="true" />
        ) : (
          <Copy size={16} aria-hidden="true" />
        )}
      </button>
      <span role="status" className={status === 'failed' ? css.failed : 'sr-only'}>
        {status === 'copied' ? labels.copied : status === 'failed' ? labels.copyFailed : ''}
      </span>
    </>
  );
}
