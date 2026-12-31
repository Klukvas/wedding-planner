import { Phone } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { callHref } from './contact-model';

export function CallLink({ name, phone }: { name: string; phone?: string | null }) {
  const t = useTranslations('timeline.contacts');
  const href = callHref(phone);
  if (!phone || !href) return null;
  return (
    <a
      href={href}
      aria-label={t('call', { name, phone })}
      className="inline-flex min-h-11 max-w-full items-center gap-2 rounded-m text-small wrap-anywhere text-link tabular-nums underline decoration-link/40 underline-offset-4 hover:bg-surface-sunken hover:decoration-link"
    >
      <Phone aria-hidden="true" size={16} className="shrink-0" />
      {phone}
    </a>
  );
}
