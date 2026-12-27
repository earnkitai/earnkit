'use client';

import { useState } from 'react';
import { Check, Copy } from '@phosphor-icons/react';
import { useReady, wait } from './use-ready';

/** Copies text and says so. plain: words only, no icon. */
export function CopyButton({ text, label = 'Copy', className = 'btn ghost sm', plain = false }: { text: string; label?: string; className?: string; plain?: boolean }) {
  const [done, setDone] = useState(false);
  const ready = useReady();
  return (
    <button
      type="button"
      className={className}
      aria-live="polite"
      {...wait(ready)}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setDone(true);
          setTimeout(() => setDone(false), 1600);
        } catch {
          // Clipboard blocked: the snippet stays selectable on the page.
        }
      }}
    >
      {!plain && (done ? <Check size={15} weight="bold" /> : <Copy size={15} />)}
      {done ? 'Copied' : label}
    </button>
  );
}
