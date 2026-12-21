'use server'

import { redirect } from 'next/navigation'
import { getSession } from '../../lib/auth/session'
import { goLiveChecked } from '../../lib/go-live'
import { payoutVia } from '../../lib/creator'
import { checkEmail, setEmailFor } from '../../lib/home'
import { TOO_MANY, payoutAllowed, resolvePayout } from '../../lib/payout'
import type { PriceSet } from '../../lib/prices'

const EMAIL_AFTER_LIVE = "You're live. Email didn't save, add it on Home."
const num = (v: unknown) => (typeof v === 'number' ? v : Number(v))

/**
 * Sets the three prices (clamped), the payout address (checksummed; a basename or ENS name is resolved
 * here again, never trusted from the client) and live = true, then goes to /live.
 * Refused unless X says the account can go live (never protected, unknown, busy or paused).
 * An optional email (the email ask) is saved to creators.email once live.
 * Problems come back as a message; nothing is thrown to the client.
 */
export async function goLive(prices: PriceSet, payout: string, via?: string, email?: string): Promise<{ error: string }> {
  const session = await getSession()
  if (!session) return { error: 'Sign in again to go live.' }
  // The optional email ask (Task 9) is checked before anything is saved; Skip sends none.
  const mail = typeof email === 'string' ? email.trim() : ''
  const bad = checkEmail(mail)
  if (bad) return { error: bad }
  if (!payoutAllowed(session.xUserId)) return { error: TOO_MANY }
  try {
    const p = prices ?? ({} as PriceSet)
    const w = await resolvePayout(String(payout ?? ''))
    if ('error' in w) return w
    const r = await goLiveChecked(session.xUserId, { post: num(p.post), video: num(p.video), podcast: num(p.podcast) }, w.address, w.name, { via: payoutVia(via) })
    if ('error' in r) return r
  } catch (e) {
    console.error(`claim: go live failed ${e instanceof Error ? e.message : 'unknown'}`)
    return { error: 'Something went wrong. Try again.' }
  }
  // Live now: an email that fails to save is said plainly and never undoes going live.
  if (mail) {
    let saved = false
    try {
      saved = 'ok' in (await setEmailFor(session.xUserId, mail))
    } catch (e) {
      console.error(`claim: email failed ${e instanceof Error ? e.name : 'unknown'}`)
    }
    if (!saved) return { error: EMAIL_AFTER_LIVE }
  }
  redirect('/live')
}
