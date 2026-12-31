'use client';

import { useEffect } from 'react';
import { forgetStart } from '@/lib/start-wedding';

/** A couple that already has a wedding gets no wizard, so the card's values have nowhere to go. */
export function ForgetStart() {
  useEffect(forgetStart, []);
  return null;
}
