'use server'

import { isAddress, type Address, type Hex } from 'viem'
import { getSession } from '../../lib/auth/session'
import { submitSignature, usdcBalance } from '../../lib/booking/create'
import { makeLimiter } from '../../lib/rate-limit'

const SIGN_IN = 'Sign in again.'
const TOO_MANY = 'Too many tries. Wait a minute.'
const payLimit = makeLimiter(20, 60_000)
const balanceLimit = makeLimiter(20, 60_000)

/** Errors are logged by name only: never the session, the brief, the wallet or a raw RPC message. */
function logged(what: string, e: unknown) {
  console.error(`book: ${what} failed ${e instanceof Error ? e.name : 'unknown'}`)
}

export async function payAction(code: string, payer: string, signature: string): Promise<{ ok: true } | { error: string }> {
  const s = await getSession()
  if (!s) return { error: SIGN_IN }
  if (!payLimit(s.xUserId)) return { error: TOO_MANY }
  try {
    return await submitSignature(String(code), s.xUserId, String(payer) as Address, String(signature) as Hex)
  } catch (e) {
    logged('pay', e)
    return { error: "The payment didn't go through. Try again in a minute." }
  }
}

/** USDC on the booking chain, base units as a decimal string. Null when Base can't be read. */
export async function balanceAction(address: string): Promise<string | null> {
  const s = await getSession()
  if (!s || !balanceLimit(s.xUserId) || typeof address !== 'string' || !isAddress(address, { strict: false })) return null
  try {
    return (await usdcBalance(address as Address)).toString()
  } catch (e) {
    logged('balance', e)
    return null
  }
}
