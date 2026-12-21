'use server'

import { getSession } from '../../lib/auth/session'
import { TOO_MANY, payoutAllowed, resolvePayout, shortAddress } from '../../lib/payout'

export type PayoutCheck = { address: string; name: string | null; short: string } | { error: string }

/**
 * Checks what a creator picked or typed (address, basename or ENS name) before anything is saved.
 * Signed-in only, so the name lookups can't be used by anyone else.
 */
export async function checkPayout(input: string): Promise<PayoutCheck> {
  const session = await getSession()
  if (!session) return { error: 'Sign in again.' }
  if (!payoutAllowed(session.xUserId)) return { error: TOO_MANY }
  try {
    const r = await resolvePayout(String(input ?? ''))
    if ('error' in r) return r
    return { address: r.address, name: r.name, short: shortAddress(r.address) }
  } catch (e) {
    // Never log the address or the session: only that a check failed.
    console.error(`payout: check failed ${e instanceof Error ? e.name : 'unknown'}`)
    return { error: 'Something went wrong. Try again.' }
  }
}
