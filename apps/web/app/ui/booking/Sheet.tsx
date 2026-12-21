'use client';

import { useEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

/**
 * A bottom sheet on phones, a centred card on desktop (mock 8). Escape or the dim closes it unless busy.
 * Portalled to the body: the booking card's backdrop-filter would otherwise contain a fixed overlay.
 */
export function Sheet({ title, onClose, busy, children }: { title: string; onClose: () => void; busy: boolean; children: ReactNode }) {
  const card = useRef<HTMLDivElement>(null);
  // Latest values for the key handler, so the mount effect (focus, scroll lock) runs once.
  const live = useRef({ onClose, busy });
  live.current = { onClose, busy };
  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    card.current?.querySelector<HTMLElement>('button, input, textarea')?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !live.current.busy) live.current.onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = prev;
      window.removeEventListener('keydown', onKey);
    };
  }, []);
  return createPortal(
    <div className="cbsh" role="presentation" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div ref={card} className="cbshc" role="dialog" aria-modal="true" aria-labelledby="cbsh-title">
        <div className="cbgrab" aria-hidden="true" />
        <h2 id="cbsh-title" className="cbsht">
          {title}
        </h2>
        {children}
      </div>
    </div>,
    document.body,
  );
}
