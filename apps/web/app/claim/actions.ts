'use server'

import { redirect } from 'next/navigation'
import { getSession } from '../../lib/auth/session'
import { goLiveChecked } from '../../lib/go-live'
import { creatorByXUserId, payoutVia } from '../../lib/creator'
import { NEED_EMAIL } from '../../lib/need-email'
import { checkEmail, setEmailFor } from '../../lib/home'
import { TOO_MANY, payoutAllowed, resolvePayout } from '../../lib/payout'
import type { PriceInput } from '../../lib/prices'

const EMAIL_AFTER_LIVE = "You're live. Email didn't save, add it on your page."

/**
 * Sets the prices (clamped; the post price is required, a blank format goes live off) and live = true. A payout address is optional (checksummed; a basename or ENS name is resolved
 * here again, never trusted from the client), then goes to /live,
 * or back to /home for someone already live for calls who is adding posts.
 * Refused unless X says the account can go live (never protected, unknown, busy or paused).
 * An email is needed unless one is saved: a booking has 72 hours, and without one they never hear of it. Saved once live.
 * Problems come back as a message; nothing is thrown to the client.
 */
export async function goLive(prices: PriceInput, payout?: string, via?: string, email?: string): Promise<{ error: string }> {
  const session = await getSession()
  if (!session) return { error: 'Sign in again to go live.' }
  // Checked before anything is saved.
  const mail = typeof email === 'string' ? email.trim() : ''
  const bad = checkEmail(mail)
  if (bad) return { error: bad }
  let adding = false
  try {
    const me = await creatorByXUserId(session.xUserId)
    adding = me?.live === true
    if (!mail && !me?.email) return { error: NEED_EMAIL }
    // The payout is optional: a wallet given here is resolved and saved, none given leaves it for Accept to ask.
    let w: { address: string; name: string | null } | null = null
    if (typeof payout === 'string' && payout.trim() !== '') {
      if (!payoutAllowed(session.xUserId)) return { error: TOO_MANY }
      const res = await resolvePayout(payout)
      if ('error' in res) return res
      w = res
    }
    const r = await goLiveChecked(session.xUserId, prices, w?.address, w?.name ?? null, { via: payoutVia(via) })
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
  redirect(adding ? '/home' : '/live')
}
