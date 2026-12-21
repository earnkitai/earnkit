'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';

/** Reloads the server view every few seconds while a chain write confirms. */
export function AutoRefresh({ every = 4000 }: { every?: number }) {
  const router = useRouter();
  useEffect(() => {
    const t = setInterval(() => router.refresh(), every);
    return () => clearInterval(t);
  }, [router, every]);
  return null;
}
