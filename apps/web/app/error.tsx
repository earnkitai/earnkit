'use client';

import { useEffect } from 'react';
import { NavBar } from './ui/NavBar';
import { FootBar } from './ui/FootBar';
import { Button } from './ui/Button';

export default function ErrorPage({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => {
    console.error(error);
  }, [error]);
  return (
    <div className="sky page">
      <NavBar />
      <main className="lost">
        <h1 className="ext">Something went wrong.</h1>
        <Button onClick={() => retry()}>Try again</Button>
      </main>
      <FootBar />
    </div>
  );
}
