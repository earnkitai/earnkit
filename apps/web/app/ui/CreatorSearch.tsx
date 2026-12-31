'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { MagnifyingGlass } from '@phosphor-icons/react';
import { Avatar } from './Avatar';
import { useEarlyText } from './use-ready';
import { formatReach } from '../../lib/worth/worth';
import type { CreatorCard } from '../../lib/search';
import { handleFromQuery, offerHandle } from '../../lib/handle-query';
import { findOfferAction } from '../creators/actions';

const CHIPS = ['All', 'AI', 'Crypto', 'Dev tools', 'Design', 'Startups'] as const;

export function CreatorSearch({ initial }: { initial: CreatorCard[] }) {
  const [q, setQ] = useState('');
  const [topic, setTopic] = useState<string>('All');
  const [list, setList] = useState<CreatorCard[]>(initial);
  const input = useRef<HTMLInputElement>(null);
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Stale-response guard: a newer tap or keystroke makes an older lookup's answer moot.
  const seq = useRef(0);
  const first = useRef(true);
  // Typed before the page was interactive: searched like anything else.
  useEarlyText(input, '', setQ);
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
      const t = q.trim();
      // An @handle or x.com link searches by the bare handle; it also ignores the topic chip so the exact match is found.
      const h = handleFromQuery(t);
      const isHandleForm = h !== null && h !== t;
      if (t) p.set('q', (h ?? t).slice(0, 60));
      if (topic !== 'All' && !isHandleForm) p.set('topic', topic);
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
  const oh = offerHandle(q, list);
  const row = oh && !oh.exact ? oh.handle : null;
  // An exact handle match goes first.
  const shown = oh?.exact ? [...list].sort((a, b) => Number(b.handle === oh.handle) - Number(a.handle === oh.handle)) : list;

  // The paid X lookup runs only here: on a tap or Enter, never on keystrokes.
  async function makeOffer() {
    if (!row || busy) return;
    const mine = ++seq.current;
    setBusy(true);
    setError(null);
    try {
      const r = await findOfferAction(row);
      if (mine !== seq.current) return;
      if ('href' in r) {
        router.push(r.href);
        return;
      }
      setError(r.error);
      setBusy(false);
    } catch {
      if (mine !== seq.current) return;
      setError('Something went wrong. Try again.');
      setBusy(false);
    }
  }

  return (
    <>
      <div className="fblock">
        <h1 className="ext ftitle">Who do you want posting about you?</h1>
        <label className="fsearch g">
          <MagnifyingGlass size={19} aria-hidden="true" />
          <input
            ref={input}
            type="search"
            className="fin"
            placeholder="Search creators or type an @handle"
            aria-label="Search creators or type an @handle"
            value={q}
            maxLength={200}
            onChange={(e) => {
              setQ(e.target.value);
              seq.current++;
              setBusy(false);
              if (error) setError(null);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && row) {
                e.preventDefault();
                void makeOffer();
              }
            }}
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
      {row && (
        <div className="foffer">
          <button type="button" className="fcard g foffbtn" onClick={() => void makeOffer()} disabled={busy} aria-busy={busy}>
            <span className="foffmain">Make an offer to @{row}</span>
            <span className="foffsub">You pay only if they say yes.</span>
          </button>
          {error && (
            <p className="foffer-err" role="alert">
              {error}
            </p>
          )}
        </div>
      )}

      {list.length === 0 ? (
        <p className="fempty">
          {filtered ? (
            'No one matches that yet.'
          ) : (
            <>
              The first creators are joining now. <Link href="/creators/join">Get paid to post</Link>
            </>
          )}
        </p>
      ) : (
        <div className="fgrid">
          {shown.map((c) => (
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
