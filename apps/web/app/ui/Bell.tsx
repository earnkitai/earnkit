'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { Bell as BellIcon } from '@phosphor-icons/react';

type Item = { id: number; href: string; title: string; body: string; at: string; seen: boolean };

const when = (iso: string) => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });

/**
 * The bell in the nav (Task 9). Server-rendered with `unseen` (a blue dot, never a count). Opening the panel
 * loads the latest 20 from /api/notifications and marks them all seen, so the dot clears. Each item is the
 * email's words ("Draftbase booked you · $540") and links where the email does (the booking, or /admin).
 */
export function Bell({ unseen }: { unseen: boolean }) {
  const [dot, setDot] = useState(unseen);
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<Item[] | null>(null);
  const [failed, setFailed] = useState(false);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => setDot(unseen), [unseen]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    const onDown = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('mousedown', onDown);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('mousedown', onDown);
    };
  }, [open]);

  const toggle = async () => {
    if (open) return setOpen(false);
    setOpen(true);
    setFailed(false);
    try {
      const r = await fetch('/api/notifications', { cache: 'no-store' });
      if (!r.ok) throw new Error(String(r.status));
      const data = (await r.json()) as { items: Item[] };
      setItems(data.items);
      if (data.items.some((i) => !i.seen) || dot) {
        await fetch('/api/notifications', { method: 'POST' });
      }
      setDot(false);
    } catch {
      setFailed(true);
    }
  };

  return (
    <div className="bell" ref={box}>
      <button type="button" className="bellbtn" aria-label="Notifications" aria-expanded={open} onClick={toggle}>
        <BellIcon size={22} />
        {dot && <span className="belldot" aria-hidden="true" />}
      </button>
      {open && (
        <div className="bellpanel g" role="region" aria-label="Notifications">
          {failed ? (
            <p className="bellnone mut">Couldn&apos;t load. Try again.</p>
          ) : items === null ? (
            <p className="bellnone mut">Loading</p>
          ) : items.length === 0 ? (
            <p className="bellnone mut">Nothing yet. Bookings show up here.</p>
          ) : (
            <ul>
              {items.map((i) => (
                <li key={i.id}>
                  <Link href={i.href} className={i.seen ? 'bellitem' : 'bellitem new'} onClick={() => setOpen(false)}>
                    <span className="bellt">
                      {i.title} · {i.body}
                    </span>
                    <span className="bellw mut" aria-hidden="true">
                      {when(i.at)}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
