'use client';

import { useEffect } from 'react';
import { api } from '@/lib/api/client';

/** Counts a visit only when a browser runs the page, so link previews are not "opens". */
export function OpenedBeacon({
  publicId,
  householdPublicId,
}: {
  publicId: string;
  householdPublicId: string;
}) {
  useEffect(() => {
    api(`/guest/${publicId}/opened`, {
      method: 'POST',
      body: { householdPublicId },
      guest: publicId,
      keepalive: true,
      // Only a statistic: a failure must not disturb the guest.
    }).catch(() => undefined);
  }, [publicId, householdPublicId]);
  return null;
}
