'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { liveAction } from '../../b/[code]/actions';

/** Mock 7c: paste the post link, then "Done, it's live". The server checks the post before anything moves. */
export function PasteLink({ code }: { code: string }) {
  const router = useRouter();
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    if (busy) return;
    if (!url.trim()) {
      setError('Paste a link to your post on X.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const r = await liveAction(code, url.trim());
      if ('error' in r) setError(r.error);
      else router.refresh();
    } catch {
      setError('Something went wrong. Try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className="cbpaste"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <input
        type="url"
        inputMode="url"
        className="cbin"
        aria-label="Post link"
        placeholder="Paste your post link"
        autoComplete="off"
        maxLength={300}
        value={url}
        onChange={(e) => {
          setUrl(e.target.value);
          setError(null);
        }}
      />
      {error && (
        <p className="bkerr cberr" role="alert">
          {error}
        </p>
      )}
      <button type="submit" className="btn cbgo" disabled={busy} aria-busy={busy}>
        {busy ? 'Checking' : "Done, it's live"}
      </button>
    </form>
  );
}
