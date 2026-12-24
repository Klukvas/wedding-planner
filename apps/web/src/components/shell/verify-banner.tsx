'use client';

import { useMutation } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { Notice } from '@/components/ui/inline-error';
import { api } from '@/lib/api/client';

export function VerifyBanner({ email }: { email: string }) {
  const t = useTranslations('common');
  const resend = useMutation({
    mutationFn: () => api('/auth/resend-verification', { method: 'POST' }),
  });
  return (
    <Notice
      tone={resend.isSuccess ? 'ok' : 'warn'}
      role="status"
      className="mb-6"
      action={
        resend.isSuccess ? null : (
          <Button size="xs" loading={resend.isPending} onClick={() => resend.mutate()}>
            {t('verifyResend')}
          </Button>
        )
      }
    >
      {resend.isSuccess ? t('verifySent') : t('verifyBanner', { email })}
    </Notice>
  );
}
