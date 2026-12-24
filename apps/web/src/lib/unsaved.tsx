'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from 'react';
import { ConfirmDialog } from '@/components/ui/dialog';

interface Guard {
  mark: (id: string, dirty: boolean) => void;
  /** True when leaving now would lose something; the dialog then continues to `href`. */
  hold: (href: string) => boolean;
}

const UnsavedContext = createContext<Guard | null>(null);

/** Asks before unsaved edits are lost: on reload, close and in-app navigation. */
export function UnsavedChangesProvider({ children }: { children: ReactNode }) {
  const t = useTranslations('common');
  const router = useRouter();
  const dirty = useRef(new Set<string>());
  const [pending, setPending] = useState<string | null>(null);

  const mark = useCallback((id: string, value: boolean) => {
    if (value) dirty.current.add(id);
    else dirty.current.delete(id);
  }, []);
  const hold = useCallback((href: string) => {
    if (dirty.current.size === 0) return false;
    setPending(href);
    return true;
  }, []);

  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if (dirty.current.size > 0) event.preventDefault();
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, []);

  const [guard] = useState(() => ({ mark, hold }));
  return (
    <UnsavedContext.Provider value={guard}>
      {children}
      <ConfirmDialog
        open={pending !== null}
        onOpenChange={(open) => !open && setPending(null)}
        title={t('leaveTitle')}
        description={t('leaveBody')}
        confirmLabel={t('leaveConfirm')}
        cancelLabel={t('stay')}
        onConfirm={() => {
          dirty.current.clear();
          if (pending) router.push(pending);
        }}
      />
    </UnsavedContext.Provider>
  );
}

export function useUnsavedChanges(isDirty: boolean): void {
  const guard = useContext(UnsavedContext);
  const id = useId();
  useEffect(() => {
    guard?.mark(id, isDirty);
    return () => guard?.mark(id, false);
  }, [guard, id, isDirty]);
}

/** A Link that respects unsaved changes; cabinet navigation uses it. */
export function GuardedLink({
  href,
  ...props
}: Omit<ComponentProps<typeof Link>, 'href'> & { href: string }) {
  const guard = useContext(UnsavedContext);
  return (
    <Link
      href={href}
      onNavigate={(event) => {
        if (guard?.hold(href)) event.preventDefault();
      }}
      {...props}
    />
  );
}
