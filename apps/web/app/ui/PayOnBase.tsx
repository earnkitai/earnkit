'use client';

import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { ArrowUpRight } from '@phosphor-icons/react';
import { BasePayButton } from './BasePayButton';
import { balanceAction, payAction, prepareAction } from '../b/[code]/actions';
import { getSigner, typedDataJson, usdc, type Provider } from './base-signer';
import { money } from './booking/format';

const ADD_FUNDS = 'https://keys.coinbase.com';
const PAID = 'Paid. Refresh.';
const FREE_USED = 'Your free first booking is used. Pay again to pay with the fee.';

type Quote = { priceCents: number; feeCents: number; totalCents: number; feeWaived: boolean };
type PreparedOk = Extract<Awaited<ReturnType<typeof prepareAction>>, { typedData: unknown }>;
const quoteOf = (p: PreparedOk): Quote => ({ priceCents: p.priceCents, feeCents: p.feeCents, totalCents: p.totalCents, feeWaived: p.feeWaived });
/** The line shown when the server's total is not the one on the card: the card updates, the next tap pays. */
const changed = (from: Quote, to: Quote) =>
  from.feeWaived && !to.feeWaived ? `Your free booking was used. New total ${money(to.totalCents)}.` : `The total changed. New total ${money(to.totalCents)}.`;

/**
 * The founder's pay step on an accepted request: the money (price, fee, total), then Pay on Base. Pay: the
 * server prepares the payment on the accepted row (the same one again while it is signable), connect Base
 * Account, check USDC, sign the USDC authorization, submit it (the server authorizes into escrow and funds the
 * booking), then refresh into the Locked screen. The server decides the fee again at prepare and at pay.
 * call (v8.0): the first name of the person whose 15 minutes these are; the same money in that page's own words.
 */
export function PayOnBase({ code, chainId, quote, call }: { code: string; chainId: number; quote: Quote; call?: string }) {
  const router = useRouter();
  const [q, setQ] = useState<Quote>(quote);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [short, setShort] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  /** One Pay at a time, even before React re-renders the disabled button. */
  const paying = useRef(false);
  const provider = useRef<Provider | null>(null);

  const pay = async () => {
    if (busy || paying.current) return;
    paying.current = true;
    setError(null);
    setShort(null);
    setNote(null);
    try {
      setBusy('Paying');
      const p = await prepareAction(code);
      if ('error' in p) {
        if (p.error === PAID) router.refresh();
        else setError(p.error);
        return;
      }
      // Money first: never open the wallet for a total the founder has not seen. Show it; the next tap pays.
      if (p.totalCents !== q.totalCents) {
        setNote(changed(q, quoteOf(p)));
        setQ(quoteOf(p));
        return;
      }

      setBusy('Confirm in Base');
      const signer = await getSigner(p.chainId || chainId, provider);
      if (!signer) {
        setError("Couldn't reach Base. Try again.");
        return;
      }
      const have = signer.balance ?? (await balanceAction(signer.address));
      // What the server will authorize, not the card's own sum.
      if (have !== null && BigInt(have) < BigInt(p.paymentInfo.maxAmount)) {
        setShort(usdc(p.paymentInfo.maxAmount));
        return;
      }
      const signature = await signer.sign(typedDataJson(p.typedData, signer.address));

      setBusy('Paying');
      const r = await payAction(code, signer.address, signature);
      if ('error' in r) {
        // The free first booking went to another booking meanwhile: show the total with the fee, the next tap pays it.
        if (r.error === FREE_USED) {
          const again = await prepareAction(code);
          if (!('error' in again) && again.totalCents !== q.totalCents) {
            setNote(changed(q, quoteOf(again)));
            setQ(quoteOf(again));
            return;
          }
        }
        setError(r.error);
        return;
      }
      router.refresh();
    } catch (e) {
      const c = (e as { code?: number })?.code;
      if (c !== 4001) setError("Couldn't reach Base. Try again.");
    } finally {
      paying.current = false;
      setBusy(null);
    }
  };

  if (short)
    return (
      <div className="bkshort fpshort">
        <p className="bkneed">You need {short} USDC on Base.</p>
        <a className="btn ghost bkadd" href={ADD_FUNDS} target="_blank" rel="noopener noreferrer">
          Add funds <ArrowUpRight size={14} />
        </a>
        <BasePayButton label="Try again" onClick={pay} disabled={!!busy} />
      </div>
    );

  return (
    <div className="fpay">
      {!call && <div className="ext cbprice">{money(q.totalCents)}</div>}
      <div className={call ? 'kglass klines' : 'cbrows fprows'}>
        <div className="cbrowi">
          <span className={call ? undefined : 'mut'}>{call ? `15 minutes with ${call}` : 'Price'}</span>
          <span>{money(q.priceCents)}</span>
        </div>
        <div className="cbrowi">
          <span className={call ? undefined : 'mut'}>{call ? 'EarnKit fee' : 'Fee'}</span>
          <span>{q.feeWaived ? '$0 · first booking' : money(q.feeCents)}</span>
        </div>
        <div className="cbrowi fptot">
          <span>{call ? 'You pay' : 'Total'}</span>
          <span>{money(q.totalCents)}</span>
        </div>
      </div>
      {note && (
        <p className="fpnote" role="status">
          {note}
        </p>
      )}
      {error && (
        <p className="bkerr cberr fperr" role="alert">
          {error}
        </p>
      )}
      <BasePayButton label={busy ?? 'Pay on Base'} onClick={pay} disabled={!!busy} aria-busy={!!busy} className="paybtn fpbtn" />
    </div>
  );
}
