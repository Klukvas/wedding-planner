'use client';

import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { ButtonLink } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { api } from '@/lib/api/client';
import { AuthHeading } from './auth-heading';

// The link works once, so remounts must share the one request.
const attempts = new Map<string, Promise<boolean>>();

function confirm(token: string): Promise<boolean> {
  let attempt = attempts.get(token);
  if (!attempt) {
    attempt = api('/auth/verify', { method: 'POST', body: { token } }).then(
      () => true,
      () => false,
    );
    attempts.set(token, attempt);
  }
  return attempt;
}

export function VerifyPanel({ token }: { token: string | null }) {
  const t = useTranslations('auth.verify');
  const [ok, setOk] = useState<boolean | null>(token ? null : false);
  useEffect(() => {
    if (!token) return;
    let live = true;
    void confirm(token).then((result) => live && setOk(result));
    return () => {
      live = false;
    };
  }, [token]);

  return (
    <div role="status">
      {ok === null ? (
        <>
          <AuthHeading title={t('title')} />
          <Spinner className="size-6 text-text-muted" />
        </>
      ) : (
        <>
          <AuthHeading
            title={t(ok ? 'doneTitle' : 'failedTitle')}
            lead={t(ok ? 'doneBody' : 'failedBody')}
          />
          <ButtonLink href="/app" variant="primary" size="lg" block>
            {t('continue')}
          </ButtonLink>
        </>
      )}
    </div>
  );
}
