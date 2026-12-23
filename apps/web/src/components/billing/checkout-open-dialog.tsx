'use client';

import { useTranslations } from 'next-intl';
import type { CheckoutOpenDetails } from '@wp/core/contracts/billing';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';

/** One page is open at a time: go on there, or give it up for the price just chosen. */
export function CheckoutOpenDialog({
  open,
  openPlan,
  openPrice,
  nextPrice,
  onReplace,
  onClose,
}: {
  open: CheckoutOpenDetails | null;
  openPlan: string;
  openPrice: string;
  nextPrice: string;
  onReplace: () => void;
  onClose: () => void;
}) {
  const t = useTranslations('billing.dialog');
  return (
    <Dialog
      open={open !== null}
      onOpenChange={(next) => !next && onClose()}
      title={t('title')}
      description={t('body', { plan: openPlan, price: openPrice, next: nextPrice })}
      footer={
        <>
          <Button onClick={onReplace}>{t('replace', { price: nextPrice })}</Button>
          {open?.url ? (
            <Button variant="primary" onClick={() => window.location.assign(open.url!)}>
              {t('continue', { price: openPrice })}
            </Button>
          ) : null}
        </>
      }
    >
      {open && !open.url ? <p className="text-small text-text-muted">{t('preparing')}</p> : null}
    </Dialog>
  );
}
