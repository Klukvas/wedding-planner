'use client';

import { useEffect, type ReactNode } from 'react';
import { accentStyle, accentVars } from './accent';

/**
 * Applies a studio accent to everything inside, dialogs and menus included: those are rendered
 * on the body, so the variables are set on the root element too. The wrapper covers the first
 * paint, before the effect runs.
 */
export function BrandTheme({ accent, children }: { accent: string | null; children: ReactNode }) {
  useEffect(() => {
    const vars = Object.entries(accentVars(accent));
    const root = document.documentElement.style;
    for (const [name, value] of vars) root.setProperty(name, value);
    return () => {
      for (const [name] of vars) root.removeProperty(name);
    };
  }, [accent]);
  return (
    <div className="contents" style={accentStyle(accent)}>
      {children}
    </div>
  );
}
