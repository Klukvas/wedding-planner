'use client';

import { useQuery } from '@tanstack/react-query';
import type { Locale } from '@wp/config/locales';
import type { LegalDocumentsDto } from '@wp/core/contracts/legal-documents';
import type { InvitePreviewDto } from '@wp/core/contracts/team';
import { Check } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useState, type ReactNode } from 'react';
import { useSalesNoticeFocus } from '@/components/billing/sales-notice';
import { Sprig } from '@/components/botanical/sprig';
import { useSignOut } from '@/components/shell/use-sign-out';
import { Button, ButtonLink } from '@/components/ui/button';
import { Notice } from '@/components/ui/inline-error';
import { Skeleton } from '@/components/ui/skeleton';
import { api } from '@/lib/api/client';
import { ApiError } from '@/lib/api/error';
import { longDate } from '@/lib/format';
import { useProblemText } from '../problem-text';
import { AcceptPanel } from './accept-panel';
import { AccountForms } from './account-forms';

interface Account {
  name: string;
  email: string;
  verified: boolean;
  studios: { id: string; name: string }[];
}

const DEAD = ['unknown', 'used', 'revoked', 'expired'] as const;

/** The same masking as the server: enough to tell two accounts apart, no more. */
const mask = (email: string) => `${email.slice(0, 1)}***${email.slice(email.lastIndexOf('@'))}`;

function Heading({ title, lead }: { title: string; lead?: ReactNode }) {
  return (
    <div className="mb-6">
      <Sprig className="mb-4 w-28" />
      <h1 className="font-display text-display-l wrap-anywhere">{title}</h1>
      {lead ? (
        <p className="mt-2 text-body-touch wrap-anywhere text-text-secondary">{lead}</p>
      ) : null}
    </div>
  );
}

export function JoinScreen({
  token,
  account,
  linkState,
  documents,
}: {
  token: string;
  documents: LegalDocumentsDto | null;
  account: Account | null;
  linkState: 'open' | 'closed' | 'unknown';
}) {
  const t = useTranslations('access.join');
  const sections = useTranslations('access.sections');
  const common = useTranslations('common');
  const locale = useLocale() as Locale;
  const problem = useProblemText();
  const signOutToLogin = useSignOut();
  const [closed, setClosed] = useState(false);
  const notice = useSalesNoticeFocus<HTMLSpanElement>(closed);
  const [mismatch, setMismatch] = useState(false);
  const [leaving, setLeaving] = useState(false);

  const preview = useQuery({
    queryKey: ['invite', token],
    queryFn: ({ signal }) =>
      api<InvitePreviewDto>('/team-invites/preview', { method: 'POST', body: { token }, signal }),
    retry: false,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
  });

  if (preview.isPending) {
    return (
      <div role="status">
        <span className="sr-only">{common('loading')}</span>
        <Skeleton className="h-11 w-72 max-w-full" />
        <Skeleton className="mt-4 h-4 w-full" />
        <Skeleton className="mt-8 h-11 w-full" />
        <Skeleton className="mt-4 h-11 w-full" />
      </div>
    );
  }

  if (preview.error) {
    const error = preview.error;
    const reason =
      error instanceof ApiError && (error.code === 'token_invalid' || error.status === 400)
        ? ((error.details as { reason?: string } | undefined)?.reason ?? 'unknown')
        : null;
    const dead = DEAD.find((value) => value === reason) ?? (reason ? 'unknown' : null);
    if (!dead) {
      return (
        <>
          <Heading title={common('errorTitle')} lead={problem(error)} />
          <Button variant="primary" onClick={() => void preview.refetch()}>
            {common('retry')}
          </Button>
        </>
      );
    }
    return (
      <>
        <Heading title={t(`dead.${dead}.title`)} lead={t(`dead.${dead}.body`)} />
        <ButtonLink href={account ? '/app' : '/login'} variant="primary">
          {t(account ? 'toCabinet' : 'signIn')}
        </ButtonLink>
      </>
    );
  }

  const data = preview.data;
  if (data.kind === 'studio_link' && (closed || linkState !== 'open')) {
    return (
      <>
        <Heading
          title={t('studio_link.title')}
          lead={
            <span ref={notice} role="status" tabIndex={-1}>
              {t(linkState === 'unknown' ? 'studio_link.unknown' : 'studio_link.closed')}
            </span>
          }
        />
        <ButtonLink href={account ? '/app' : '/login'}>
          {t(account ? 'toCabinet' : 'signIn')}
        </ButtonLink>
      </>
    );
  }
  const values = {
    inviter: data.inviterName,
    couple: data.couple ?? '',
    studio: data.studioName ?? '',
  };
  const wrongAccount = account !== null && (mismatch || mask(account.email) !== data.email);
  const signOutHere = async () => {
    setLeaving(true);
    try {
      await api('/auth/logout', { method: 'POST' });
      window.location.reload();
    } catch {
      await signOutToLogin();
    }
  };

  return (
    <>
      <Heading title={t(`${data.kind}.title`, values)} lead={t(`${data.kind}.lead`, values)} />

      {data.kind === 'helper' ? (
        <div className="mb-6 border-y border-line py-3">
          <p className="mb-2 text-small text-text-muted">{t('youGet')}</p>
          <ul className="grid gap-1.5">
            {(['overview', ...data.sections] as const).map((section) => (
              <li key={section} className="flex items-start gap-2">
                <Check size={16} aria-hidden="true" className="mt-0.5 text-accent" />
                {sections(`${section}.label`)}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <p className="mb-6 text-small text-text-muted">
        {t('sentTo', { email: data.email, date: longDate(data.expiresAt.slice(0, 10), locale) })}
      </p>

      {account === null ? (
        <>
          <p className="mb-4">{t('sameEmail')}</p>
          <AccountForms
            documents={documents}
            onClosed={data.kind === 'studio_link' ? () => setClosed(true) : undefined}
          />
        </>
      ) : wrongAccount ? (
        <div className="grid gap-4">
          <Notice tone="warn" role="status">
            {t('wrongAccount', { current: account.email, invited: data.email })}
          </Notice>
          <Button
            variant="primary"
            size="lg"
            block
            loading={leaving}
            onClick={() => void signOutHere()}
          >
            {t('switchAccount')}
          </Button>
        </div>
      ) : !account.verified ? (
        <Unverified email={account.email} />
      ) : (
        <>
          <p className="mb-4 text-small wrap-anywhere text-text-secondary">
            {t('signedInAs', { email: account.email })}
          </p>
          <AcceptPanel
            token={token}
            preview={data}
            studios={account.studios}
            onMismatch={() => setMismatch(true)}
          />
        </>
      )}
    </>
  );
}

function Unverified({ email }: { email: string }) {
  const t = useTranslations('access.join');
  const common = useTranslations('common');
  const problem = useProblemText();
  const [state, setState] = useState<'idle' | 'busy' | 'sent'>('idle');
  const [failure, setFailure] = useState<string | null>(null);
  const resend = async () => {
    setState('busy');
    setFailure(null);
    try {
      await api('/auth/resend-verification', { method: 'POST' });
      setState('sent');
    } catch (error) {
      setFailure(problem(error));
      setState('idle');
    }
  };
  return (
    <div className="grid gap-4">
      <Notice tone="warn" role="status">
        {t('verify', { email })}
      </Notice>
      {failure ? <Notice tone="danger">{failure}</Notice> : null}
      <Button variant="primary" size="lg" block onClick={() => window.location.reload()}>
        {t('verified')}
      </Button>
      <Button block loading={state === 'busy'} disabled={state === 'sent'} onClick={resend}>
        {common(state === 'sent' ? 'verifySent' : 'verifyResend')}
      </Button>
    </div>
  );
}
