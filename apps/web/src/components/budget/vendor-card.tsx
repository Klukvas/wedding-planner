'use client';

import { CONTRACT_MAX_BYTES, type VendorDto } from '@wp/core/contracts/budget';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { FileText, Paperclip, Pencil, Plus, Trash2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/dialog';
import { IconButton } from '@/components/ui/icon-button';
import { InlineError } from '@/components/ui/inline-error';
import { api } from '@/lib/api/client';
import { useErrorText } from '@/lib/query/use-error-text';
import { PaymentList, sortPayments, type PaymentListProps } from './payments';

const ACCEPT = '.pdf,.jpg,.jpeg,.png,.docx';
const MAX_MB = Math.floor(CONTRACT_MAX_BYTES / 1024 / 1024);
const link =
  'inline-flex min-w-0 items-center rounded-xs text-accent underline decoration-accent/40 underline-offset-3 hover:decoration-accent max-md:min-h-11';

function Contract({
  weddingId,
  vendor,
  canWrite,
}: {
  weddingId: string;
  vendor: VendorDto;
  canWrite: boolean;
}) {
  const t = useTranslations('budget');
  const errorText = useErrorText();
  const client = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const [tooLarge, setTooLarge] = useState(false);
  const [removing, setRemoving] = useState(false);
  const path = `/weddings/${weddingId}/budget/vendors/${vendor.id}/contract`;
  const reload = () => client.invalidateQueries({ queryKey: ['budget', weddingId] });
  const upload = useMutation({
    // Offline, fail and say so: a paused save only spins.
    networkMode: 'always',
    mutationFn: (file: File) => {
      const body = new FormData();
      body.append('file', file);
      return api(path, { method: 'PUT', body });
    },
    meta: { silent: true },
    onSuccess: reload,
  });
  const remove = useMutation({
    networkMode: 'always',
    mutationFn: () => api(path, { method: 'DELETE' }),
    onSuccess: reload,
  });
  const failure = tooLarge
    ? t('vendors.tooLarge', { size: MAX_MB })
    : upload.error
      ? errorText(upload.error)
      : null;
  const { contract } = vendor;

  return (
    <div>
      <p className="text-caption text-text-muted">{t('vendors.contract')}</p>
      {contract ? (
        <div className="flex items-center gap-1">
          <a href={`/api/v1${path}`} download={contract.name} className={`${link} mr-auto gap-2`}>
            <FileText size={16} aria-hidden="true" className="shrink-0" />
            <span className="min-w-0 truncate">{contract.name}</span>
          </a>
          {canWrite ? (
            <>
              <IconButton
                icon={Paperclip}
                label={t('vendors.replaceName', { name: vendor.name })}
                loading={upload.isPending}
                onClick={() => input.current?.click()}
              />
              <IconButton
                icon={Trash2}
                label={t('vendors.removeContract', { name: vendor.name })}
                onClick={() => setRemoving(true)}
              />
            </>
          ) : null}
        </div>
      ) : canWrite ? (
        <>
          <Button
            size="sm"
            icon={Paperclip}
            loading={upload.isPending}
            aria-label={t('vendors.uploadName', { name: vendor.name })}
            onClick={() => input.current?.click()}
          >
            {t('vendors.upload')}
          </Button>
          <p className="mt-1 text-caption text-text-muted">
            {t('vendors.contractHint', { size: MAX_MB })}
          </p>
        </>
      ) : (
        <p className="text-small text-text-muted">{t('vendors.noTotal')}</p>
      )}
      {upload.isPending ? (
        <p role="status" className="text-caption text-text-muted">
          {t('vendors.uploading')}
        </p>
      ) : null}
      {failure ? <InlineError className="mt-2">{failure}</InlineError> : null}
      {canWrite ? (
        <input
          ref={input}
          type="file"
          accept={ACCEPT}
          className="hidden"
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = '';
            if (!file) return;
            upload.reset();
            setTooLarge(file.size > CONTRACT_MAX_BYTES);
            if (file.size <= CONTRACT_MAX_BYTES) upload.mutate(file);
          }}
        />
      ) : null}
      <ConfirmDialog
        open={removing}
        onOpenChange={setRemoving}
        title={t('vendors.removeContractTitle')}
        description={t('vendors.removeContractBody', { name: contract?.name ?? '' })}
        confirmLabel={t('vendors.removeContractConfirm')}
        onConfirm={() => remove.mutateAsync()}
      />
    </div>
  );
}

export function VendorCard({
  weddingId,
  vendor,
  canWrite,
  onEdit,
  onAddPayment,
  payments,
}: {
  weddingId: string;
  vendor: VendorDto;
  canWrite: boolean;
  onEdit: () => void;
  onAddPayment: () => void;
  payments: Omit<PaymentListProps, 'payments'>;
}) {
  const t = useTranslations('budget');
  const { money } = payments;
  const amounts = [
    [t('vendors.total'), vendor.totalMinor],
    [t('vendors.paid'), vendor.paidMinor],
    [t('vendors.outstanding'), vendor.outstandingMinor],
  ] as const;
  return (
    <li className="grid min-w-0 grid-cols-1 content-start gap-3 rounded-l border border-line bg-surface p-4">
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <h2 className="font-display text-display-s break-words">{vendor.name}</h2>
          {vendor.service ? (
            <p className="text-small break-words text-text-muted">{vendor.service}</p>
          ) : null}
        </div>
        {canWrite ? (
          <IconButton
            icon={Pencil}
            label={t('vendors.edit', { name: vendor.name })}
            onClick={onEdit}
          />
        ) : null}
      </div>

      {vendor.contactName || vendor.phone || vendor.email || vendor.website ? (
        <ul className="grid grid-cols-1 gap-0.5 text-small">
          {vendor.contactName ? <li className="break-words">{vendor.contactName}</li> : null}
          {vendor.phone ? (
            <li>
              <a href={`tel:${vendor.phone.replace(/[^\d+]/g, '')}`} className={link}>
                {vendor.phone}
              </a>
            </li>
          ) : null}
          {vendor.email ? (
            <li className="min-w-0">
              <a href={`mailto:${vendor.email}`} className={`${link} break-all`}>
                {vendor.email}
              </a>
            </li>
          ) : null}
          {vendor.website ? (
            <li className="min-w-0">
              <a
                href={vendor.website}
                target="_blank"
                rel="noopener noreferrer"
                className={`${link} break-all`}
              >
                {vendor.website.replace(/^https:\/\//, '')}
              </a>
            </li>
          ) : null}
        </ul>
      ) : null}
      {vendor.note ? (
        <p className="text-small break-words whitespace-pre-line text-text-secondary">
          {vendor.note}
        </p>
      ) : null}

      <dl className="grid grid-cols-3 gap-2 border-y border-line py-2">
        {amounts.map(([label, value]) => (
          <div key={label} className="min-w-0">
            <dt className="text-caption text-text-muted">{label}</dt>
            <dd className="font-medium break-words tabular-nums">
              {value === null ? (
                <span className="font-normal text-text-muted">{t('vendors.noTotal')}</span>
              ) : (
                money(value)
              )}
            </dd>
          </div>
        ))}
      </dl>

      <Contract weddingId={weddingId} vendor={vendor} canWrite={canWrite} />

      <div>
        {vendor.payments.length > 0 ? (
          <PaymentList {...payments} payments={sortPayments(vendor.payments)} />
        ) : null}
        {canWrite ? (
          <Button
            variant="quiet"
            size="sm"
            icon={Plus}
            onClick={onAddPayment}
            aria-label={t('payments.addFor', { name: vendor.name })}
          >
            {t('payments.add')}
          </Button>
        ) : null}
      </div>
    </li>
  );
}
