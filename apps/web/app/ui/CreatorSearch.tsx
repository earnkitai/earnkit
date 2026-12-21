'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { MagnifyingGlass } from '@phosphor-icons/react';
import { Avatar } from './Avatar';
import { formatReach } from '../../lib/worth/worth';
import type { CreatorCard } from '../../lib/search';

const CHIPS = ['All', 'AI', 'Crypto', 'Dev tools', 'Design', 'Startups'] as const;

export function CreatorSearch({ initial }: { initial: CreatorCard[] }) {
  const [q, setQ] = useState('');
  const [topic, setTopic] = useState<string>('All');
  const [list, setList] = useState<CreatorCard[]>(initial);
  const input = useRef<HTMLInputElement>(null);
  const first = useRef(true);
  // Set once the "/" shortcut is listening (after hydration); tests wait for it.
  const [ready, setReady] = useState(false);

  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    const ctl = new AbortController();
    const t = setTimeout(async () => {
      const p = new URLSearchParams();
      if (q.trim()) p.set('q', q.trim().slice(0, 60));
      if (topic !== 'All') p.set('topic', topic);
      try {
        const res = await fetch(`/api/creators?${p}`, { signal: ctl.signal, cache: 'no-store' });
        if (res.ok) setList(await res.json());
      } catch {
        /* aborted or offline: keep the current list */
      }
    }, 200);
    return () => {
      clearTimeout(t);
      ctl.abort();
    };
  }, [q, topic]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey) return;
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable)) return;
      e.preventDefault();
      input.current?.focus();
    };
    window.addEventListener('keydown', onKey);
    setReady(true);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const filtered = q.trim() !== '' || topic !== 'All';

  return (
    <>
      <div className="fblock">
        <h1 className="ext ftitle">Find creators</h1>
        <label className="fsearch g">
          <MagnifyingGlass size={19} aria-hidden="true" />
          <input
            ref={input}
            type="search"
            className="fin"
            placeholder="What are you promoting?"
            aria-label="What are you promoting?"
            value={q}
            maxLength={60}
            onChange={(e) => setQ(e.target.value)}
            autoComplete="off"
            data-ready={ready ? '1' : undefined}
          />
          <kbd aria-hidden="true">/</kbd>
        </label>
        <div className="fchips" role="group" aria-label="Topics">
          {CHIPS.map((c) => (
            <button
              key={c}
              type="button"
              className={`fchip${topic === c ? ' on' : ' g'}`}
              aria-pressed={topic === c}
              onClick={() => setTopic(c)}
            >
              {c}
            </button>
          ))}
        </div>
      </div>

      {list.length === 0 ? (
        <p className="fempty">
          {filtered ? (
            'No one matches that yet.'
          ) : (
            <>
              The first creators are joining now. <Link href="/">See what yours is worth</Link>
            </>
          )}
        </p>
      ) : (
        <div className="fgrid">
          {list.map((c) => (
            <Link key={c.handle} href={`/@${c.handle}`} className="fcard g">
              <div className="fwho">
                <Avatar url={c.avatarUrl} label={c.name} size={44} className="fav" fallbackClassName="fav ffall" />
                <div className="fnm">
                  <div className="fname">{c.name}</div>
                  <div className="fhandle">@{c.handle}</div>
                  <div className="fmreach">{formatReach(c.reach)} see a post</div>
                </div>
              </div>
              <div className="fnums">
                <div>
                  <div className="ext fnum">{formatReach(c.reach)}</div>
                  <div className="flbl">See a post</div>
                </div>
                <div className="fr">
                  <div className="ext fnum">${c.pricePost.toLocaleString('en-US')}</div>
                  <div className="flbl">A post</div>
                </div>
              </div>
            </Link>
          ))}
        </div>
      )}
    </>
  );
}
