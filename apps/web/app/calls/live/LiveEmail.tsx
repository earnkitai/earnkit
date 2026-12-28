'use client';

import { useRef, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { saveEmailOn } from '../../home/actions';
import { useReady, wait } from '../../ui/use-ready';

/**
 * The email a request goes to, then /home. Left blank, or as it was, nothing is saved. The box keeps its own value,
 * so an email typed before the page is interactive (a slow phone) is still there on Done, which waits until it is.
 * off: they turned booking emails off. The box starts empty, so Done changes nothing unless they type an address.
 */
export function LiveEmail({ saved, off }: { saved: string; off: boolean }) {
  const ready = useReady();
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  return (
    <form
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        if (pending) return;
        start(async () => {
          const v = (input.current?.value ?? '').trim();
          if (v && v !== saved) {
            const r = await saveEmailOn(v).catch(() => ({ error: 'Something went wrong. Try again.' }));
            if ('error' in r) return setError(r.error);
          }
          router.push('/home');
        });
      }}
    >
      <label className="kfld">
        <span>Your email</span>
        <input
          className="kin"
          type="email"
          inputMode="email"
          autoComplete="email"
          placeholder="you@company.com"
          maxLength={254}
          ref={input}
          defaultValue={saved}
          aria-describedby="kemailh"
          onChange={() => setError(null)}
        />
      </label>
      <p id="kemailh" className="mut khint">
        We&apos;ll write when someone asks for a call.{off && ' Your booking emails are off now, and an address here turns them on.'}
      </p>
      <p className="kerr" role="alert">{error}</p>
      <button type="submit" className="btn kwide" {...wait(ready)} aria-busy={pending}>
        Done
      </button>
    </form>
  );
}
