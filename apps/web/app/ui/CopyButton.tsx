'use client';

import { useState } from 'react';
import { Check, Copy } from '@phosphor-icons/react';

export function CopyButton({ text, label = 'Copy' }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className="btn ghost sm"
      aria-live="polite"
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
      {done ? <Check size={15} weight="bold" /> : <Copy size={15} />}
      {done ? 'Copied' : label}
    </button>
  );
}
