import { goLiveFor, type PayoutVia } from './creator'
import { lookupSelf } from './lookup'
import type { PriceInput } from './prices'
import type { XProvider } from './x/provider'

const REFUSED: Record<string, string> = {
  protected: "Your account is private, so founders can't see your posts. Make it public on X, then come back.",
  paused: 'Lookups are paused right now. Try again soon.',
  busy: 'Our X lookups are busy. Try again in a minute.',
}

/**
 * Goes live only when X says this account can: 'claimable', 'too_few_posts' (starting prices) or an
 * already live member. Protected, unknown, busy, paused or failed lookups never go live.
 */
export async function goLiveChecked(
  xUserId: string,
  prices: PriceInput,
  payoutAddress: string | undefined,
  payoutName: string | null = null,
  opts: { provider?: XProvider; via?: PayoutVia } = {},
): Promise<{ ok: true } | { error: string }> {
  const r = await lookupSelf(xUserId, { provider: opts.provider })
  if (r.kind !== 'claimable' && r.kind !== 'too_few_posts' && r.kind !== 'member') {
    return { error: REFUSED[r.kind] ?? 'Sign in again to go live.' }
  }
  return goLiveFor(xUserId, prices, payoutAddress, payoutName, opts.via ?? null)
}
