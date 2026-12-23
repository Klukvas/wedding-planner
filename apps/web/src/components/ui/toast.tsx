'use client';

import * as Radix from '@radix-ui/react-toast';
import { X } from 'lucide-react';
import { useTranslations } from 'next-intl';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { cx } from './cx';

export interface ToastInput {
  message: ReactNode;
  /** Errors stay until closed and are announced at once. */
  tone?: 'neutral' | 'error';
  action?: { label: string; onClick: () => void };
  /** A toast with the same id replaces the earlier one instead of piling up. */
  id?: string;
}

interface Toast extends ToastInput {
  id: string;
  open: boolean;
}

const ToastContext = createContext<((toast: ToastInput) => void) | null>(null);
const PlaceContext = createContext<((atTop: boolean) => void) | null>(null);

export function useToast(): (toast: ToastInput) => void {
  const show = useContext(ToastContext);
  if (!show) throw new Error('useToast needs a ToastProvider');
  return show;
}

/** While `active`, toasts show at the top: the screen has its own controls at the bottom. */
export function useToastsAtTop(active: boolean): void {
  const place = useContext(PlaceContext);
  useEffect(() => {
    if (!active) return;
    place?.(true);
    return () => place?.(false);
  }, [active, place]);
}

let sequence = 0;

export function ToastProvider({ children }: { children: ReactNode }) {
  const t = useTranslations('common');
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [atTop, setAtTop] = useState(false);
  const show = useCallback((input: ToastInput) => {
    const id = input.id ?? `toast-${++sequence}`;
    setToasts((list) => [...list.filter((item) => item.id !== id), { ...input, id, open: true }]);
  }, []);
  const close = (id: string) => {
    setToasts((list) => list.map((item) => (item.id === id ? { ...item, open: false } : item)));
    // Leave time for the exit animation before the element goes.
    setTimeout(() => setToasts((list) => list.filter((item) => item.id !== id || item.open)), 200);
  };
  const value = useMemo(() => show, [show]);

  return (
    <ToastContext.Provider value={value}>
      <PlaceContext.Provider value={setAtTop}>
        <Radix.Provider duration={5000} label={t('notification')}>
          {children}
          {toasts.map((toast) => (
            <Radix.Root
              key={toast.id}
              open={toast.open}
              onOpenChange={(open) => !open && close(toast.id)}
              type={toast.tone === 'error' ? 'foreground' : 'background'}
              duration={toast.tone === 'error' ? Infinity : undefined}
              // The action goes under the sentence: beside it, a long one squeezes the text to a word a line.
              className="anim-toast pointer-events-auto grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 rounded-m bg-text py-2 pr-2 pl-4 text-body text-text-on-ink shadow-lift"
            >
              <Radix.Description
                role={toast.tone === 'error' ? 'alert' : undefined}
                className="col-start-1 row-start-1 min-w-0 py-1"
              >
                {toast.message}
              </Radix.Description>
              {toast.action ? (
                <Radix.Action altText={toast.action.label} asChild>
                  <button
                    type="button"
                    onClick={toast.action.onClick}
                    className="col-start-1 row-start-2 -ml-2 min-h-8 justify-self-start rounded-s px-2 text-left font-medium underline underline-offset-3 outline-text-on-ink max-md:min-h-11"
                  >
                    {toast.action.label}
                  </button>
                </Radix.Action>
              ) : null}
              <Radix.Close
                aria-label={t('close')}
                className="col-start-2 row-start-1 flex size-8 items-center self-start justify-center rounded-s outline-text-on-ink hover:bg-ink-hover max-md:size-11"
              >
                <X size={16} aria-hidden="true" />
              </Radix.Close>
            </Radix.Root>
          ))}
          <Radix.Viewport
            label={t('notifications')}
            className={cx(
              'pointer-events-none fixed inset-x-4 z-60 m-0 flex list-none flex-col gap-2 p-0 md:right-6 md:left-auto md:w-90',
              atTop
                ? 'top-28 lg:top-16'
                : 'bottom-[calc(var(--tabbar-height)+12px+env(safe-area-inset-bottom))] md:bottom-6',
            )}
          />
        </Radix.Provider>
      </PlaceContext.Provider>
    </ToastContext.Provider>
  );
}
