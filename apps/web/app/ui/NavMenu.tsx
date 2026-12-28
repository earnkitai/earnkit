'use client';

import Link from 'next/link';
import { useState } from 'react';
import { List, X } from '@phosphor-icons/react';

export function NavMenu({ calls = false, signedIn = false, bookings = false }: { calls?: boolean; signedIn?: boolean; bookings?: boolean }) {
  const [open, setOpen] = useState(false);
  const links: [string, string][] = calls
    ? [
        ...(signedIn ? [['/home', 'Home'] as [string, string]] : []),
        ['/people', 'Find people'],
        ...(bookings ? [['/bookings', 'Bookings'] as [string, string]] : []),
        ['/creators', 'Creators'],
        ['/docs', 'Docs'],
      ]
    : [['/creators', 'Find creators'], ['/docs', 'Docs']];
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
