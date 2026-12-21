'use client';

import { useEffect } from 'react';
import { Nav } from './ui/Nav';
import { Footer } from './ui/Footer';
import { Button } from './ui/Button';

export default function ErrorPage({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => {
    console.error(error);
  }, [error]);
  return (
    <div className="sky page">
      <Nav />
      <main className="lost">
        <h1 className="ext">Something went wrong.</h1>
        <Button onClick={() => retry()}>Try again</Button>
      </main>
      <Footer />
    </div>
  );
}
