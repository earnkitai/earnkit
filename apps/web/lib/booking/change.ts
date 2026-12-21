import { now as clockNow } from '../clock'
import { getEscrow } from '../chain/escrow'
import { redactedMessage } from '../chain/errors'
import { receiveAuthTypedData } from '../chain/payment-info'
import { act, getBooking, startReauth } from './store'
import { needsReauth } from './machine'
import { wire, type WirePaymentInfo, type WireTypedData } from './create'

/**
 * The founder's answers (Task 5): approve or cancel a change, flag a live post. Every path goes through the
 * store (act or startReauth), which settles first and checks the role under the row lock.
 *
 * approveChange:
 * - same or lower price: patched in place (act approve_change). The escrow stays; release captures the
 *   new total with its fee, then voids the rest.
 * - higher price: returns the new payment to sign. submitSignature then authorizes it, and only once it
 *   is on chain is the old one voided (store.authorizeChange).
 */

type Done = { ok: true } | { error: string }
export type Reauthorize = { reauthorize: { typedData: WireTypedData; paymentInfo: WirePaymentInfo } }

const done = (r: object): Done => ('error' in r ? { error: String((r as { error: string }).error) } : { ok: true })

export async function approveChange(code: string, founderXId: string, now: Date = clockNow()): Promise<Done | Reauthorize> {
  const b = await getBooking(code)
  if (!b) return { error: 'Booking not found.' }
  if (!needsReauth(b)) return done(await act(code, { xUserId: founderXId }, 'approve_change', {}, now))
  const r = await startReauth(code, founderXId, now)
  if ('error' in r) return r
  if ('funded' in r) return { ok: true }
  const pi = r.reauth.paymentInfo
  try {
    const nonce = await getEscrow().nonce(pi)
    return { reauthorize: { typedData: wire(receiveAuthTypedData(pi, nonce)), paymentInfo: wire(pi) } }
  } catch (e) {
    console.error(`booking: reauth nonce read failed ${redactedMessage(e)}`)
    return { error: "Couldn't reach Base. Try again." }
  }
}

export async function cancelChange(code: string, founderXId: string, now: Date = clockNow()): Promise<Done> {
  return done(await act(code, { xUserId: founderXId }, 'cancel_change', {}, now))
}

export async function flagBooking(code: string, founderXId: string, note: string | undefined, now: Date = clockNow()): Promise<Done> {
  return done(await act(code, { xUserId: founderXId }, 'flag', { note: typeof note === 'string' ? note.slice(0, 500) : undefined }, now))
}
