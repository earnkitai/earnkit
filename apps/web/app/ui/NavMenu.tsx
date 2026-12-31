'use client';

import Link from 'next/link';
import { useState } from 'react';
import { List, X } from '@phosphor-icons/react';

export function NavMenu({ intros = false, calls = false, signedIn = false, creator = false, bookings = false, known = false }: { intros?: boolean; calls?: boolean; signedIn?: boolean; creator?: boolean; bookings?: boolean; known?: boolean }) {
  const [open, setOpen] = useState(false);
  const home: [string, string][] = signedIn ? [['/home', 'Home']] : [];
  // The picture that opens it on a wide screen is hidden on a phone.
  const page: [string, string][] = creator ? [['/home', 'Your creator page']] : [];
  const booked: [string, string][] = bookings ? [['/bookings', 'Bookings']] : [];
  const links: [string, string][] = intros
    ? [['/', 'Intros'], ['/intros', known ? 'Your intros' : 'Sign in'], ['/creators', 'Creators'], ...page, ...booked, ['/docs', 'Docs']]
    : calls
      ? [...home, ['/people', 'Find people'], ...booked, ['/creators', 'Creators'], ['/docs', 'Docs']]
      : [...home, ['/creators', 'Find creators'], ...booked, ...(creator ? [] : [['/creators/join', 'For creators'] as [string, string]]), ['/docs', 'Docs'], ...(signedIn ? [] : [['/x/start?next=/home', 'Sign in'] as [string, string]])];
  return (
    <div className="navmenu">
      <button type="button" className="burger" aria-label="Menu" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? <X size={22} /> : <List size={22} />}
      </button>
      {open && (
        <div className="menusheet g">
          {links.map(([href, label]) => (href.startsWith('/x/') ? <a key={href} href={href}>{label}</a> : <Link key={href} href={href} onClick={() => setOpen(false)}>{label}</Link>))}
        </div>
      )}
    </div>
  );
}
