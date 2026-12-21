'use server'

import { redirect } from 'next/navigation'
import { getSession } from '../../lib/auth/session'
import { goLiveFor } from '../../lib/creator'
import type { PriceSet } from '../../lib/prices'

const num = (v: unknown) => (typeof v === 'number' ? v : Number(v))

/**
 * Sets the three prices (clamped), the payout address (checksummed) and live = true, then goes to /live.
 * Problems come back as a message; nothing is thrown to the client.
 */
export async function goLive(prices: PriceSet, payoutAddress: `0x${string}` | string): Promise<{ error: string }> {
  const session = await getSession()
  if (!session) return { error: 'Sign in again to go live.' }
  try {
    const p = prices ?? ({} as PriceSet)
    const r = await goLiveFor(session.xUserId, { post: num(p.post), video: num(p.video), podcast: num(p.podcast) }, String(payoutAddress ?? ''))
    if ('error' in r) return r
  } catch (e) {
    console.error(`claim: go live failed ${e instanceof Error ? e.message : 'unknown'}`)
    return { error: 'Something went wrong. Try again.' }
  }
  redirect('/live')
}
