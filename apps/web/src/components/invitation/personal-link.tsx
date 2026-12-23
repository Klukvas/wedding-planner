'use client';

import type { PersonalLinkDto } from '@wp/core/contracts/rsvp';
import { Check, Copy } from 'lucide-react';
import { useRef, useState } from 'react';
import { api } from '@/lib/api/client';
import css from './personal-link.module.css';

export interface PersonalLinkLabels {
  title: string;
  body: string;
  warning: string;
  copy: string;
  copied: string;
  manual: string;
  failed: string;
}

/** The way out of a messenger's built-in browser (D15). */
export function PersonalLink({
  publicId,
  labels,
}: {
  publicId: string;
  labels: PersonalLinkLabels;
}) {
  const [url, setUrl] = useState<string | null>(null);
  const [status, setStatus] = useState<'idle' | 'copied' | 'manual' | 'failed'>('idle');
  const field = useRef<HTMLInputElement>(null);

  const load = async () => {
    if (url) return url;
    const link = await api<PersonalLinkDto>(`/guest/${publicId}/personal-link`, {
      guest: publicId,
    });
    setUrl(link.url);
    return link.url;
  };

  const copy = async () => {
    const loading = load();
    try {
      // Safari allows a clipboard write only when it starts inside the tap itself, so it gets
      // the promise rather than the text.
      if (typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
        const blob = loading.then((text) => new Blob([text], { type: 'text/plain' }));
        await navigator.clipboard.write([new ClipboardItem({ 'text/plain': blob })]);
      } else {
        await navigator.clipboard.writeText(await loading);
      }
      setStatus('copied');
    } catch {
      try {
        await loading;
        setStatus('manual');
        requestAnimationFrame(() => field.current?.select());
      } catch {
        setStatus('failed');
      }
    }
  };

  return (
    <section className={css.box} aria-labelledby="personal-link-title">
      <h2 id="personal-link-title">{labels.title}</h2>
      <p>{labels.body}</p>
      <button type="button" onClick={copy}>
        {status === 'copied' ? (
          <Check size={16} aria-hidden="true" />
        ) : (
          <Copy size={16} aria-hidden="true" />
        )}
        {labels.copy}
      </button>
      {status === 'manual' && url ? (
        <label className={css.manual}>
          {labels.manual}
          <input ref={field} readOnly value={url} onFocus={(e) => e.target.select()} />
        </label>
      ) : null}
      <p role="status" className={css.status}>
        {status === 'copied' ? labels.copied : status === 'failed' ? labels.failed : ''}
      </p>
      <p className={css.warning}>{labels.warning}</p>
    </section>
  );
}
