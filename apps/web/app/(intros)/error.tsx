'use client';

import { useEffect } from 'react';
import { Screen, Title } from './parts';

export default function ErrorPage({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => {
    console.error(error);
  }, [error]);
  return (
    <Screen id="error">
      <Title>Something went wrong.</Title>
      <button type="button" className="btn wgo inext" onClick={() => retry()}>Try again</button>
    </Screen>
  );
}
