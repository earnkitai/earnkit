'use client';

import Link from 'next/link';
import { useState } from 'react';
import { List, X } from '@phosphor-icons/react';

export function NavMenu({ signedIn = false, bookings = false }: { signedIn?: boolean; bookings?: boolean }) {
  const [open, setOpen] = useState(false);
  const links: [string, string][] = [
    ...(signedIn ? [['/home', 'Home'] as [string, string]] : []),
    ['/', 'Intros'],
    ['/creators', 'Creators'],
    ...(bookings ? [['/bookings', 'Bookings'] as [string, string]] : []),
    ['/docs', 'Docs'],
  ];
  return (
    <div className="navmenu">
      <button type="button" className="burger" aria-label="Menu" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? <X size={22} /> : <List size={22} />}
      </button>
      {open && (
        <div className="menusheet g">
          {links.map(([href, label]) => (
            <Link key={href} href={href} onClick={() => setOpen(false)}>{label}</Link>
          ))}
        </div>
      )}
    </div>
  );
}
