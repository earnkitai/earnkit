import type { Metadata } from 'next';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { connection } from 'next/server';
import { notFound } from 'next/navigation';
import { testOn } from './on';
import './test.css';

export const metadata: Metadata = { title: 'Test page', robots: { index: false, follow: false } };

/** For walking the whole journey on this computer: no real payment, no real email. Not there in production. */
export default async function TestLayout({ children }: { children: ReactNode }) {
  await connection();
  if (!testOn()) notFound();
  return (
    <main className="testp">
      <div>
        <span className="tag">TEST PAGE. Nothing here is real, and it only exists on this computer.</span>
        <nav aria-label="Test pages"><Link href="/test">People</Link><Link href="/test/mail">Emails</Link><Link href="/">The site</Link></nav>
        {children}
      </div>
    </main>
  );
}
