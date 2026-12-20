import type { Metadata } from 'next';
import { Nav } from './ui/Nav';
import { Footer } from './ui/Footer';
import { Button } from './ui/Button';

export const metadata: Metadata = { title: 'Not found', robots: { index: false } };

export default function NotFound() {
  return (
    <div className="sky page">
      <Nav />
      <main className="lost">
        <h1 className="ext">This page isn&apos;t here.</h1>
        <Button href="/">Go home</Button>
      </main>
      <Footer />
    </div>
  );
}
