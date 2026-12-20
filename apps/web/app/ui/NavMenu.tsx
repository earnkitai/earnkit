'use client';

import Link from 'next/link';
import { useState } from 'react';
import { List, X } from '@phosphor-icons/react';

export function NavMenu() {
  const [open, setOpen] = useState(false);
  return (
    <div className="navmenu">
      <button type="button" className="burger" aria-label="Menu" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? <X size={22} /> : <List size={22} />}
      </button>
      {open && (
        <div className="menusheet g">
          <Link href="/creators" onClick={() => setOpen(false)}>Find creators</Link>
          <Link href="/docs" onClick={() => setOpen(false)}>Docs</Link>
        </div>
      )}
    </div>
  );
}
