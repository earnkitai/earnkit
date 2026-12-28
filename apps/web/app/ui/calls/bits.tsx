'use client';

import { useEffect, useState, useSyncExternalStore, useTransition } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import type { Line } from '../../../lib/calls/says';
import { moment, oneLine, type Moment } from '../../../lib/calls/when';

export const FAILED = 'Something went wrong. Try again.';
type Result = { ok: true } | { error: string };

/** The reader's own zone. UTC until the page is interactive: the server can't know it. */
export const useZone = (): string =>
  useSyncExternalStore(
    () => () => {},
    () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
    () => 'UTC',
  );
export const useMoment = (iso: string, short = false): Moment => moment(iso, useZone(), short);

/** "Tue 5 Jan, 10:00 AM GMT+5:30", in the reader's zone. */
export function When({ iso }: { iso: string }) {
  return <time dateTime={iso}>{oneLine(useMoment(iso, true))}</time>;
}
/** "Tue 5 Jan". */
export function Day({ iso }: { iso: string }) {
  return <time dateTime={iso}>{useMoment(iso, true).day}</time>;
}

/** A sentence from lib/calls/says.ts, with its times in the reader's zone. */
export const Says = ({ line }: { line: Line }) => (
  <>
    {line.map((p, i) => (typeof p === 'string' ? p : <When key={i} iso={p.at} />))}
  </>
);

/** Runs one action at a time, says its error, and shows the page as it is afterwards (refused: after a refusal too, and what it said). A session that ran out goes to sign-in and back. */
export function useAct({ refused }: { refused?: (error: string) => void } = {}) {
  const router = useRouter();
  const path = usePathname();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const run = (f: () => Promise<Result>, done?: () => void) => {
    if (pending) return;
    start(async () => {
      setError(null);
      const r = await f().catch(() => ({ error: FAILED }));
      if ('error' in r) {
        if (r.error === 'Sign in again.') return window.location.assign(`/x/start?next=${encodeURIComponent(path)}`);
        setError(r.error);
        if (!refused) return;
        refused(r.error);
        router.refresh();
        return;
      }
      done?.();
      router.refresh();
    });
  };
  return { run, pending, error, setError };
}

/** An open page looks again when the clock changes what it says. */
export function RefreshAt({ iso }: { iso: string | null }) {
  const router = useRouter();
  useEffect(() => {
    if (!iso) return;
    const ms = new Date(iso).getTime() - Date.now() + 1000;
    // Far off (or a timer longer than a browser can hold): the next visit reads it anyway.
    if (ms > 24 * 3600_000) return;
    const t = setTimeout(() => router.refresh(), Math.max(ms, 1000));
    return () => clearTimeout(t);
  }, [router, iso]);
  return null;
}
