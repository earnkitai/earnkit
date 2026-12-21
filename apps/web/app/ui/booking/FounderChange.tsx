'use client';

import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { ArrowUpRight } from '@phosphor-icons/react';
import { approveChangeAction, cancelChangeAction } from '../../b/[code]/actions';
import { balanceAction, payAction } from '../../book/actions';
import { getSigner, typedDataJson, usdc, type Provider } from '../base-signer';

const ADD_FUNDS = 'https://keys.coinbase.com';
const WRONG = 'Something went wrong. Try again.';

/**
 * Mock 8b: the founder answers a change in one tap. Approve: same or lower price is done at once; a higher
 * price asks Base to sign the new total, and the server swaps to it before the old payment comes back.
 * Cancel: the booking is cancelled and the money comes back.
 */
export function FounderChange({ code, creatorHandle, higher }: { code: string; creatorHandle: string; higher: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [short, setShort] = useState<string | null>(null);
  const working = useRef(false);
  const provider = useRef<Provider | null>(null);

  const run = async (f: () => Promise<void>) => {
    if (working.current) return;
    working.current = true;
    setError(null);
    setShort(null);
    try {
      await f();
    } catch (e) {
      const c = (e as { code?: number })?.code;
      if (c !== 4001) setError(higher ? "Couldn't reach Base. Try again." : WRONG);
    } finally {
      working.current = false;
      setBusy(null);
    }
  };

  const approve = () =>
    run(async () => {
      setBusy('Approving');
      const r = await approveChangeAction(code);
      if ('error' in r) return setError(r.error);
      if ('ok' in r) return router.refresh();
      setBusy('Confirm in Base');
      const signer = await getSigner(r.chainId, provider);
      if (!signer) return setError("Couldn't reach Base. Try again.");
      const pi = r.reauthorize.paymentInfo;
      const have = signer.balance ?? (await balanceAction(signer.address));
      if (have !== null && BigInt(have) < BigInt(pi.maxAmount)) return setShort(usdc(pi.maxAmount));
      const signature = await signer.sign(typedDataJson(r.reauthorize.typedData, signer.address));
      setBusy('Paying');
      const p = await payAction(code, signer.address, signature);
      if ('error' in p) return setError(p.error);
      router.refresh();
    });

  const cancel = () =>
    run(async () => {
      setBusy('Cancelling');
      const r = await cancelChangeAction(code);
      if ('error' in r) return setError(r.error);
      router.refresh();
    });

  return (
    <div className="cbacts">
      {error && (
        <p className="bkerr cberr" role="alert">
          {error}
        </p>
      )}
      {short && (
        <div className="cbtip fvshort">
          <span>
            You need {short} USDC on Base. The money held now comes back once the new payment is in.
          </span>
          <a className="btn ghost sm" href={ADD_FUNDS} target="_blank" rel="noopener noreferrer">
            Add funds <ArrowUpRight size={14} />
          </a>
        </div>
      )}
      <button type="button" className="btn cbgo" onClick={approve} disabled={!!busy} aria-busy={busy === 'Approving' || busy === 'Paying'}>
        {busy && busy !== 'Cancelling' ? busy : 'Approve'}
      </button>
      <div className="cbpair">
        <a className="btn ghost" href={`https://x.com/${creatorHandle}`} target="_blank" rel="noopener noreferrer">
          Reply
        </a>
        <button type="button" className="btn ghost" onClick={cancel} disabled={!!busy}>
          {busy === 'Cancelling' ? 'Cancelling' : 'Cancel'}
        </button>
      </div>
    </div>
  );
}
